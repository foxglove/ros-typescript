// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { MessageDefinition } from "@foxglove/message-definition";

import decodeString from "./decodeString";
import { resolveMessageDefinition } from "./resolveMessageDefinition";
import { validateMessageDefinitionsForCodegen } from "./validateMessageDefinitions";

type TypedArray =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array;

interface TypedArrayConstructor {
  new (length?: number): TypedArray;
  new (buffer: ArrayBuffer, byteOffset: number, length: number): TypedArray;
  BYTES_PER_ELEMENT: number;
}

// this has hard-coded buffer reading functions for each
// of the standard message types http://docs.ros.org/api/std_msgs/html/index-msg.html
// eventually custom types decompose into these standard types
export class StandardTypeReader {
  buffer: ArrayBufferView;
  offset: number;
  view: DataView;

  constructor(buffer: ArrayBufferView) {
    this.buffer = buffer;
    this.offset = 0;
    this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  string(): string {
    const len = this.uint32();
    const totalOffset = this.view.byteOffset + this.offset;
    const maxLen = this.view.byteLength - this.offset;
    if (len < 0 || len > maxLen) {
      throw new RangeError(`String deserialization error: length ${len}, maxLength ${maxLen}`);
    }
    const data = new Uint8Array(this.view.buffer, totalOffset, len);
    this.offset += len;
    return decodeString(data);
  }

  bool(): boolean {
    return this.uint8() !== 0;
  }

  int8(): number {
    return this.view.getInt8(this.offset++);
  }

  uint8(): number {
    return this.view.getUint8(this.offset++);
  }

  typedArray(
    len: number | null | undefined,
    TypedArrayConstructor: TypedArrayConstructor,
  ): TypedArray {
    const arrayLength = len ?? this.uint32();
    const view = this.view;
    const totalOffset = this.offset + view.byteOffset;
    this.offset += arrayLength * TypedArrayConstructor.BYTES_PER_ELEMENT;

    // new TypedArray(...) will throw if you try to make a typed array on unaligned boundary
    // but for aligned access we can use a typed array and avoid any extra memory alloc/copy
    if (totalOffset % TypedArrayConstructor.BYTES_PER_ELEMENT === 0) {
      return new TypedArrayConstructor(view.buffer, totalOffset, arrayLength);
    }

    // copy the data to align it
    // using _set_ is slightly faster than slice on the array buffer according to benchmarks when written
    const size = TypedArrayConstructor.BYTES_PER_ELEMENT * arrayLength;
    const copy = new Uint8Array(size);
    copy.set(new Uint8Array(view.buffer, totalOffset, size));
    return new TypedArrayConstructor(copy.buffer, copy.byteOffset, arrayLength);
  }

  int16(): number {
    const result = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return result;
  }

  uint16(): number {
    const result = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return result;
  }

  int32(): number {
    const result = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return result;
  }

  uint32(): number {
    const result = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return result;
  }

  float32(): number {
    const result = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return result;
  }

  float64(): number {
    const result = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return result;
  }

  int64(): bigint {
    const offset = this.offset;
    this.offset += 8;
    return this.view.getBigInt64(offset, true);
  }

  uint64(): bigint {
    const offset = this.offset;
    this.offset += 8;
    return this.view.getBigUint64(offset, true);
  }

  time(): { sec: number; nsec: number } {
    const offset = this.offset;
    this.offset += 8;
    const sec = this.view.getUint32(offset, true);
    const nsec = this.view.getUint32(offset + 4, true);
    return { sec, nsec };
  }

  duration(): { sec: number; nsec: number } {
    const offset = this.offset;
    this.offset += 8;
    const sec = this.view.getInt32(offset, true);
    const nsec = this.view.getInt32(offset + 4, true);
    return { sec, nsec };
  }
}

type MessageRecord = Record<string, unknown>;
type RecordConstructor = {
  new (reader: StandardTypeReader): MessageRecord;
  prototype: MessageRecord;
};
type Primitive = Exclude<keyof StandardTypeReader, "buffer" | "view" | "offset" | "typedArray">;

/** The constructor and wire-order fields used to decode one ROS message definition. */
type RecordDecodingPlan = {
  fields: (Field | FieldArray)[];
  Parser: RecordConstructor;
  freeze: boolean;
};

type FieldElement = Primitive | RecordDecodingPlan;

type Field = {
  name: string;
  type: FieldElement;
};

type FieldArray = {
  name: string;
  elementCount: number | "uint32Prefix";
} & ({ element: FieldElement } | { typedArrayConstructor: TypedArrayConstructor });

const typedArrayConstructors = new Map<string, TypedArrayConstructor>([
  ["int8", Int8Array],
  ["uint8", Uint8Array],
  ["int16", Int16Array],
  ["uint16", Uint16Array],
  ["int32", Int32Array],
  ["uint32", Uint32Array],
  ["int64", BigInt64Array],
  ["uint64", BigUint64Array],
  ["float32", Float32Array],
  ["float64", Float64Array],
]);

class RecordDecoder {
  readonly #reader: StandardTypeReader;

  constructor(reader: StandardTypeReader) {
    this.#reader = reader;
  }

  readRecord(record: MessageRecord, plan: RecordDecodingPlan): void {
    for (const field of plan.fields) {
      record[field.name] =
        "elementCount" in field
          ? this.#createArrayFromBuffer(field)
          : this.#readElement(field.type);
    }
    if (plan.freeze) {
      Object.freeze(record);
    }
  }

  #createArrayFromBuffer(field: FieldArray): TypedArray | unknown[] {
    const count =
      field.elementCount === "uint32Prefix" ? this.#reader.uint32() : field.elementCount;
    if ("typedArrayConstructor" in field) {
      return this.#reader.typedArray(count, field.typedArrayConstructor);
    }
    const values = new Array<unknown>(count);
    for (let index = 0; index < count; index++) {
      values[index] = this.#readElement(field.element);
    }
    return values;
  }

  #readElement(element: FieldElement): unknown {
    if (typeof element === "string") {
      return this.#reader[element]();
    }
    // Preserve instanceof checks without running the parser constructor, which creates a new decoder.
    const nested = Object.create(element.Parser.prototype) as MessageRecord;
    this.readRecord(nested, element);
    return nested;
  }
}

export const createParsers = ({
  definitions,
  options = {},
  topLevelReaderKey,
}: {
  definitions: readonly MessageDefinition[];
  options?: { freeze?: boolean };
  topLevelReaderKey: string;
}): Map<string, new (reader: StandardTypeReader) => unknown> => {
  if (definitions.length === 0) {
    throw new Error("no types given");
  }
  validateMessageDefinitionsForCodegen(definitions);
  const rootType = definitions.find((type) => type.name == undefined) ?? definitions[0]!;
  const plans = new Map<MessageDefinition, RecordDecodingPlan>();
  const freeze = options.freeze === true;
  for (const type of definitions) {
    function Parser(this: MessageRecord, reader: StandardTypeReader): void {
      new RecordDecoder(reader).readRecord(this, plan);
    }
    const plan: RecordDecodingPlan = {
      fields: [],
      Parser: Parser as typeof Parser & RecordConstructor,
      freeze,
    };
    plans.set(type, plan);
  }
  for (const type of definitions) {
    const { fields } = plans.get(type)!;
    for (const field of type.definitions) {
      if (field.isConstant === true) {
        continue;
      }
      const element =
        field.isComplex === true
          ? plans.get(resolveMessageDefinition(definitions, field.type))!
          : (field.type as Primitive);
      if (field.isArray !== true) {
        fields.push({ name: field.name, type: element });
        continue;
      }
      const elementCount = field.arrayLength ?? "uint32Prefix";
      if (typeof element === "string") {
        const typedArrayConstructor = typedArrayConstructors.get(element);
        if (typedArrayConstructor != undefined) {
          fields.push({ name: field.name, elementCount, typedArrayConstructor });
          continue;
        }
      }
      fields.push({ name: field.name, elementCount, element });
    }
  }
  const builtReaders = new Map<string, RecordConstructor>([
    [topLevelReaderKey, plans.get(rootType)!.Parser],
  ]);
  for (const [type, { Parser }] of plans) {
    if (type.name != undefined) {
      builtReaders.set(type.name, Parser);
    }
  }
  return builtReaders;
};

export class MessageReader {
  reader: new (reader: StandardTypeReader) => unknown;
  #lastReadByteLength = 0;
  #lastReadHadTrailingBytes = false;

  /**
   * True when the most recent decode finished before reaching the end of the buffer. This can
   * signal a schema/payload version mismatch.
   */
  lastReadHadTrailingBytes(): boolean {
    return this.#lastReadHadTrailingBytes;
  }

  /**
   * Number of bytes consumed by the most recent decode.
   */
  lastReadByteLength(): number {
    return this.#lastReadByteLength;
  }

  // takes an object message definition and returns
  // a message reader which can be used to read messages based
  // on the message definition
  constructor(definitions: readonly MessageDefinition[], options: { freeze?: boolean } = {}) {
    this.reader = createParsers({ definitions, options, topLevelReaderKey: "<toplevel>" }).get(
      "<toplevel>",
    )!;
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  readMessage<T = unknown>(buffer: ArrayBufferView): T {
    const reader = new StandardTypeReader(buffer);
    const value = new this.reader(reader) as T;
    this.#lastReadByteLength = reader.offset;
    this.#lastReadHadTrailingBytes = this.#lastReadByteLength < buffer.byteLength;
    return value;
  }
}
