// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { MessageDefinition } from "@foxglove/message-definition";

import { fixedSizeTypes, FixedSizeTypes } from "./BuiltinDeserialize";
import { resolveMessageDefinition } from "./resolveMessageDefinition";
import { stringLengthUtf8 } from "./stringLengthUtf8";
import { validateMessageDefinitionsForCodegen } from "./validateMessageDefinitions";

export interface Time {
  // whole seconds
  sec: number;
  // additional nanoseconds past the sec value
  nsec: number;
}

// write a Time object to a DataView.
function writeTime(time: Time, view: DataView, offset: number): void {
  view.setUint32(offset, time.sec, true);
  view.setUint32(offset + 4, time.nsec, true);
}

class StandardTypeOffsetCalculator {
  offset = 0;

  // Returns the current offset and increments the next offset by `byteCount`.
  _incrementAndReturn(byteCount: number): number {
    const offset = this.offset;
    this.offset += byteCount;
    return offset;
  }

  // The following are used in the StandardTypeWriter.
  string(value: string): number {
    // uint32 length
    if (typeof value !== "string") {
      throw new Error(`Expected string but got ${typeof value}`);
    }
    const length = 4 + stringLengthUtf8(value);
    return this._incrementAndReturn(length);
  }

  bool(): number {
    return this.uint8();
  }

  int8(): number {
    return this._incrementAndReturn(1);
  }

  uint8(): number {
    return this._incrementAndReturn(1);
  }

  int16(): number {
    return this._incrementAndReturn(2);
  }

  uint16(): number {
    return this._incrementAndReturn(2);
  }

  int32(): number {
    return this._incrementAndReturn(4);
  }

  uint32(): number {
    return this._incrementAndReturn(4);
  }

  float32(): number {
    return this._incrementAndReturn(4);
  }

  float64(): number {
    return this._incrementAndReturn(8);
  }

  int64(): number {
    return this._incrementAndReturn(8);
  }

  uint64(): number {
    return this._incrementAndReturn(8);
  }

  time(): number {
    return this._incrementAndReturn(8);
  }

  duration(): number {
    return this._incrementAndReturn(8);
  }
}

// this has hard-coded data writing functions for each
// of the standard message types http://docs.ros.org/api/std_msgs/html/index-msg.html
// eventually custom types decompose into these standard types
class StandardTypeWriter {
  data: Uint8Array;
  view: DataView;
  textEncoder?: TextEncoder;
  offsetCalculator: StandardTypeOffsetCalculator;

  constructor(data: Uint8Array) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.offsetCalculator = new StandardTypeOffsetCalculator();
  }

  string(value: string): void {
    this.textEncoder ??= new TextEncoder();
    const stringOffset = this.offsetCalculator.string(value);
    const stringLength = this.offsetCalculator.offset - stringOffset - 4;
    this.view.setUint32(stringOffset, stringLength, true);
    const { read, written } = this.textEncoder.encodeInto(
      value,
      this.data.subarray(stringOffset + 4),
    );
    if (read !== value.length) {
      throw new Error(
        `Not enough space to encode string into subarray (wrote ${read} of ${
          value.length
        } code units into ${written} of ${this.data.subarray(stringOffset + 4).length} bytes)`,
      );
    }
  }

  // eslint-disable-next-line @foxglove/no-boolean-parameters
  bool(value: boolean): void {
    this.uint8(value ? 1 : 0);
  }

  int8(value: number): void {
    this.view.setInt8(this.offsetCalculator.int8(), value);
  }

  uint8(value: number): void {
    this.view.setUint8(this.offsetCalculator.uint8(), value);
  }

  int16(value: number): void {
    this.view.setInt16(this.offsetCalculator.int16(), value, true);
  }

  uint16(value: number): void {
    this.view.setUint16(this.offsetCalculator.uint16(), value, true);
  }

  int32(value: number): void {
    this.view.setInt32(this.offsetCalculator.int32(), value, true);
  }

  uint32(value: number): void {
    this.view.setUint32(this.offsetCalculator.uint32(), value, true);
  }

  float32(value: number): void {
    this.view.setFloat32(this.offsetCalculator.float32(), value, true);
  }

  float64(value: number): void {
    this.view.setFloat64(this.offsetCalculator.float64(), value, true);
  }

  int64(value: bigint | number): void {
    this.view.setBigInt64(this.offsetCalculator.int64(), BigInt(value), true);
  }

  uint64(value: bigint | number): void {
    this.view.setBigUint64(this.offsetCalculator.uint64(), BigInt(value), true);
  }

  time(time: Time): void {
    writeTime(time, this.view, this.offsetCalculator.time());
  }

  duration(time: Time): void {
    writeTime(time, this.view, this.offsetCalculator.time());
  }
}

type WriterAndSizeCalculator = {
  writer: (message: unknown, output: Uint8Array) => Uint8Array;
  byteSizeCalculator: (message: unknown) => number;
};

// Resolve ROS names once so V8 can use a numeric switch in the write loop.
const FieldType = {
  string: 0,
  bool: 1,
  int8: 2,
  uint8: 3,
  int16: 4,
  uint16: 5,
  int32: 6,
  uint32: 7,
  int64: 8,
  uint64: 9,
  float32: 10,
  float64: 11,
  time: 12,
  duration: 13,
  message: 14,
  array: 15,
} as const;
type FieldType = (typeof FieldType)[keyof typeof FieldType];

type Field = {
  name: string;
  type: FieldType;
  subFields: Field[] | undefined;
  arrayLength: number | undefined;
  elementSize: number | undefined;
  writeArray: ArrayWriter | undefined;
};

type ArrayWriter = (target: StandardTypeWriter, values: ArrayLike<unknown>, length: number) => void;

function writeByteArray(
  target: StandardTypeWriter,
  values: ArrayLike<unknown>,
  length: number,
): void {
  // Keep sequential writes for overlapping views and mismatched fixed-length arrays.
  if (
    (values instanceof Uint8Array || values instanceof Int8Array) &&
    values.length === length &&
    values.buffer !== target.data.buffer &&
    length <= target.data.length - target.offsetCalculator.offset
  ) {
    target.data.set(values, target.offsetCalculator.offset);
    target.offsetCalculator.offset += length;
    return;
  }
  // Signed and unsigned 8-bit integers have the same low byte.
  for (let index = 0; index < length; index++) {
    target.uint8(values[index] as number);
  }
}

// Keep the type-specific loops. A shared loop calling target[type](...) was
// much slower in V8 benchmarks with multiple array types.
const primitiveArrayWriters = new Map<string, ArrayWriter>([
  [
    "bool",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.bool(values[index] as boolean);
      }
    },
  ],
  ["int8", writeByteArray],
  ["uint8", writeByteArray],
  [
    "int16",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.int16(values[index] as number);
      }
    },
  ],
  [
    "uint16",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.uint16(values[index] as number);
      }
    },
  ],
  [
    "int32",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.int32(values[index] as number);
      }
    },
  ],
  [
    "uint32",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.uint32(values[index] as number);
      }
    },
  ],
  [
    "int64",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.int64(values[index] as bigint | number);
      }
    },
  ],
  [
    "uint64",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.uint64(values[index] as bigint | number);
      }
    },
  ],
  [
    "float32",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.float32(values[index] as number);
      }
    },
  ],
  [
    "float64",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.float64(values[index] as number);
      }
    },
  ],
  [
    "time",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.time(values[index] as Time);
      }
    },
  ],
  [
    "duration",
    (target, values, length) => {
      for (let index = 0; index < length; index++) {
        target.duration(values[index] as Time);
      }
    },
  ],
]);

function writeArrayField(
  writer: StandardTypeWriter,
  field: Field,
  values: ArrayLike<unknown>,
): void {
  const length = field.arrayLength ?? values.length;
  if (field.arrayLength == undefined) {
    writer.uint32(length);
  }
  if (field.subFields != undefined) {
    for (let index = 0; index < length; index++) {
      writeMessageFields(writer, field.subFields, values[index]);
    }
  } else if (field.writeArray != undefined) {
    field.writeArray(writer, values, length);
  } else {
    for (let index = 0; index < length; index++) {
      writer.string(values[index] as string);
    }
  }
}

function writeMessageFields(writer: StandardTypeWriter, fields: Field[], message: unknown): void {
  const record = message as Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/prefer-for-of -- V8 skipped inlining with for...of in benchmarks.
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    const value = record[field.name];
    // Keep the direct calls. Per-field callbacks are much slower in V8 with mixed schemas.
    switch (field.type) {
      case FieldType.string:
        writer.string(value as string);
        break;
      case FieldType.bool:
        writer.bool(value as boolean);
        break;
      case FieldType.int8:
        writer.int8(value as number);
        break;
      case FieldType.uint8:
        writer.uint8(value as number);
        break;
      case FieldType.int16:
        writer.int16(value as number);
        break;
      case FieldType.uint16:
        writer.uint16(value as number);
        break;
      case FieldType.int32:
        writer.int32(value as number);
        break;
      case FieldType.uint32:
        writer.uint32(value as number);
        break;
      case FieldType.int64:
        writer.int64(value as bigint | number);
        break;
      case FieldType.uint64:
        writer.uint64(value as bigint | number);
        break;
      case FieldType.float32:
        writer.float32(value as number);
        break;
      case FieldType.float64:
        writer.float64(value as number);
        break;
      case FieldType.time:
        writer.time(value as Time);
        break;
      case FieldType.duration:
        writer.duration(value as Time);
        break;
      case FieldType.message:
        writeMessageFields(writer, field.subFields!, value);
        break;
      case FieldType.array:
        writeArrayField(writer, field, value as ArrayLike<unknown>);
        break;
    }
  }
}

function calculateMessageSize(
  calculator: StandardTypeOffsetCalculator,
  fields: Field[],
  message: unknown,
): void {
  const record = message as Record<string, unknown>;
  for (const field of fields) {
    if (field.type !== FieldType.array) {
      if (field.subFields != undefined) {
        calculateMessageSize(calculator, field.subFields, record[field.name]);
      } else if (field.elementSize != undefined) {
        calculator.offset += field.elementSize;
      } else {
        calculator.string(record[field.name] as string);
      }
      continue;
    }
    const values = record[field.name] as ArrayLike<unknown>;
    const length = field.arrayLength ?? values.length;
    if (field.arrayLength == undefined) {
      calculator.uint32();
    }
    if (field.elementSize != undefined) {
      calculator.offset += length * field.elementSize;
    } else if (field.subFields != undefined) {
      for (let index = 0; index < length; index++) {
        calculateMessageSize(calculator, field.subFields, values[index]);
      }
    } else {
      for (let index = 0; index < length; index++) {
        calculator.string(values[index] as string);
      }
    }
  }
}

function createWriterAndSizeCalculator(types: MessageDefinition[]): WriterAndSizeCalculator {
  if (types.length === 0) {
    throw new Error("no types given");
  }
  validateMessageDefinitionsForCodegen(types);
  const rootType = types.find((type) => type.name == undefined) ?? types[0]!;
  const typeFields = new Map<MessageDefinition, Field[]>();
  for (const type of types) {
    typeFields.set(type, []);
  }
  for (const type of types) {
    const fields = typeFields.get(type)!;
    for (const field of type.definitions) {
      if (field.isConstant === true) {
        continue;
      }
      const subFields =
        field.isComplex === true
          ? typeFields.get(resolveMessageDefinition(types, field.type))!
          : undefined;
      let fieldType: FieldType;
      if (field.isArray === true) {
        fieldType = FieldType.array;
      } else if (subFields != undefined) {
        fieldType = FieldType.message;
      } else {
        fieldType = FieldType[field.type as keyof typeof FieldType];
      }
      fields.push({
        name: field.name,
        type: fieldType,
        subFields,
        arrayLength: field.arrayLength,
        elementSize:
          subFields == undefined ? fixedSizeTypes.get(field.type as FixedSizeTypes) : undefined,
        writeArray:
          field.isArray === true && subFields == undefined
            ? primitiveArrayWriters.get(field.type)
            : undefined,
      });
    }
  }
  const rootFields = typeFields.get(rootType)!;
  return {
    writer(message: unknown, data: Uint8Array): Uint8Array {
      const writer = new StandardTypeWriter(data);
      writeMessageFields(writer, rootFields, message);
      return writer.data;
    },
    byteSizeCalculator(message: unknown): number {
      const calculator = new StandardTypeOffsetCalculator();
      calculateMessageSize(calculator, rootFields, message);
      return calculator.offset;
    },
  };
}

export class MessageWriter {
  writer: (message: unknown, output: Uint8Array) => Uint8Array;
  byteSizeCalculator: (message: unknown) => number;

  // takes an object string message definition and returns
  // a message writer which can be used to write messages based
  // on the message definition
  constructor(definitions: MessageDefinition[]) {
    const { writer, byteSizeCalculator } = createWriterAndSizeCalculator(definitions);
    this.writer = writer;
    this.byteSizeCalculator = byteSizeCalculator;
  }

  // Calculates the byte size needed to write this message in bytes.
  calculateByteSize(message: unknown): number {
    return this.byteSizeCalculator(message);
  }

  // output is optional - if it is not provided, a Uint8Array will be generated.
  writeMessage(message: unknown, output?: Uint8Array): Uint8Array {
    return this.writer(message, output ?? new Uint8Array(this.calculateByteSize(message)));
  }
}
