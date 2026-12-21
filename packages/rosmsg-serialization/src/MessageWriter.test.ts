// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import type { MessageDefinition } from "@foxglove/message-definition";
import { parse as parseMessageDefinition } from "@foxglove/rosmsg";

import { MessageReader } from "./MessageReader";
import { MessageWriter } from "./MessageWriter";

const getStringBytes = (str: string): Uint8Array => {
  const textData = new TextEncoder().encode(str);
  const output = new Uint8Array(4 + textData.length);
  new DataView(output.buffer).setUint32(0, textData.length, true);
  output.set(textData, 4);
  return output;
};

function concat(list: readonly Uint8Array[]): Uint8Array {
  const length = list.reduce((sum, entry) => sum + entry.length, 0);
  const output = new Uint8Array(length);
  let i = 0;
  for (const entry of list) {
    output.set(entry, i);
    i += entry.length;
  }
  return output;
}

function writeInt8(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setInt8(offset, value);
}

function writeInt16LE(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setInt16(offset, value, true);
}

function writeUInt16LE(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setUint16(offset, value, true);
}

function writeInt32LE(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setInt32(offset, value, true);
}

function writeUInt32LE(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setUint32(offset, value, true);
}

function writeFloatLE(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setFloat32(offset, value, true);
}

function writeDoubleLE(data: Uint8Array, value: number, offset: number): void {
  new DataView(data.buffer, data.byteOffset).setFloat64(offset, value, true);
}

describe("MessageWriter", () => {
  it.each([
    { type: "uint8", values: [257, -1, 3.9], bytes: [1, 255, 3] },
    { type: "int16", values: [-32769, 65537, -3.9], bytes: [255, 127, 1, 0, 253, 255] },
    { type: "float32", values: [1.5, -2.25], bytes: [0, 0, 192, 63, 0, 0, 16, 192] },
    { type: "bool", values: [false, true, false], bytes: [0, 1, 0] },
    {
      type: "int64",
      values: [1, -2n],
      bytes: [1, 0, 0, 0, 0, 0, 0, 0, 254, 255, 255, 255, 255, 255, 255, 255],
    },
  ])("preserves $type array encoding and coercion", ({ type, values, bytes }) => {
    const writer = new MessageWriter(parseMessageDefinition(`${type}[] values`));
    const expected = new Uint8Array([values.length, 0, 0, 0, ...bytes]);
    expect(writer.calculateByteSize({ values })).toBe(expected.byteLength);
    expect(writer.writeMessage({ values })).toEqual(expected);
  });

  it("writes a large numeric array into an unaligned output view", () => {
    const values = Uint16Array.from({ length: 4096 }, (_, index) => index * 17);
    const writer = new MessageWriter(parseMessageDefinition("uint16[] values"));
    const expected = new Uint8Array(4 + values.length * 2);
    expected.set([0, 16, 0, 0]);
    for (let index = 0; index < values.length; index++) {
      expected[4 + index * 2] = values[index]! & 255;
      expected[5 + index * 2] = values[index]! >>> 8;
    }
    const backing = new Uint8Array(expected.length + 2).fill(99);
    const output = backing.subarray(1, -1);
    expect(writer.calculateByteSize({ values })).toBe(expected.length);
    expect(writer.writeMessage({ values }, output)).toBe(output);
    expect(output).toEqual(expected);
    expect(backing[0]).toBe(99);
    expect(backing[backing.length - 1]).toBe(99);
  });

  it("constructs, sizes and writes messages with runtime code generation disabled", () => {
    const definitions = parseMessageDefinition(
      "test/Value[] values\n===\nMSG: test/Value\nuint8 data",
    );
    const functionSpy = jest.spyOn(globalThis, "Function").mockImplementation(() => {
      throw new Error("Runtime code generation is disabled");
    });
    const evalSpy = jest.spyOn(globalThis, "eval").mockImplementation(() => {
      throw new Error("Runtime code generation is disabled");
    });
    try {
      const writer = new MessageWriter(definitions);
      const message = { values: [{ data: 7 }, { data: 9 }] };
      expect(writer.calculateByteSize(message)).toBe(6);
      expect(writer.writeMessage(message)).toEqual(new Uint8Array([2, 0, 0, 0, 7, 9]));
      const backing = new Uint8Array(8).fill(99);
      expect(writer.writeMessage(message, backing.subarray(1, 7))).toEqual(
        new Uint8Array([2, 0, 0, 0, 7, 9]),
      );
      expect(backing).toEqual(new Uint8Array([99, 2, 0, 0, 0, 7, 9, 99]));
    } finally {
      functionSpy.mockRestore();
      evalSpy.mockRestore();
    }
  });

  it.each(["prototype", "constructor", "class", "let", "eval", "arguments", "Type0"])(
    "writes a complex type named %s without using it as an identifier",
    (name) => {
      const definitions: MessageDefinition[] = [
        { definitions: [{ name: "value", type: name, isComplex: true }] },
        { name, definitions: [{ name: "data", type: "uint8" }] },
      ];
      const writer = new MessageWriter(definitions);
      expect(writer.writeMessage({ value: { data: 7 } })).toEqual(new Uint8Array([7]));
    },
  );

  it("writes distinct types that have the same underscore spelling", () => {
    const definitions = parseMessageDefinition(
      "a/b_c first\na_b/c second\n===\nMSG: a/b_c\nuint8 x\n===\nMSG: a_b/c\nuint16 y",
    );
    const writer = new MessageWriter(definitions);
    const message = { first: { x: 1 }, second: { y: 770 } };
    expect(writer.calculateByteSize(message)).toBe(3);
    expect(writer.writeMessage(message)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it.each(["toObject", "toJSON", "constructor"])("preserves the eager field %s", (name) => {
    const definitions = parseMessageDefinition(`uint8 ${name}`);
    const message = { [name]: 7 };
    const bytes = new MessageWriter(definitions).writeMessage(message);
    expect(bytes).toEqual(new Uint8Array([7]));
    expect(new MessageReader(definitions).readMessage(bytes)).toEqual(message);
  });

  it("rejects invalid ROS field names before generating writers", () => {
    const globalWithMarker = globalThis as typeof globalThis & {
      rosmsgSerializationWriterInjected?: boolean;
    };
    delete globalWithMarker.rosmsgSerializationWriterInjected;
    const payloadName = 'x"]; globalThis.rosmsgSerializationWriterInjected = true; message["y';
    const definitions: MessageDefinition[] = [
      {
        definitions: [
          {
            name: payloadName,
            type: "string",
            isArray: false,
            isComplex: false,
            isConstant: false,
          },
        ],
      },
    ];

    expect(() => new MessageWriter(definitions)).toThrow(/valid ROS field name/);
    expect(globalWithMarker.rosmsgSerializationWriterInjected).toBeUndefined();
  });

  it.each([
    { description: "punctuation", typeName: "foo-msgs/Inner" },
    { description: "a line terminator", typeName: "foo\u2028msgs/Inner" },
  ])("rejects ROS type names containing $description before generating writers", ({ typeName }) => {
    const definitions = parseMessageDefinition(`Inner inner\n===\nMSG: ${typeName}\nstring data`);

    expect(() => new MessageWriter(definitions)).toThrow(
      `'${typeName}' is not a valid ROS type name`,
    );
  });

  it("rejects non-complex field types containing a slash before generating writers", () => {
    const definitions: MessageDefinition[] = [
      {
        definitions: [
          {
            name: "data",
            type: "x/eval",
            isArray: false,
            isComplex: false,
            isConstant: false,
          },
        ],
      },
    ];

    expect(() => new MessageWriter(definitions)).toThrow(
      `'x/eval' is not a valid ROS primitive type name`,
    );
  });

  describe("simple type", () => {
    const testNum = (
      type: string,
      size: number,
      expected: number,
      cb: (data: Uint8Array) => void,
    ): void => {
      const data = new Uint8Array(size);
      const message = { foo: expected };
      cb(data);
      it(`writes message ${JSON.stringify(message)} containing ${type}`, () => {
        const writer = new MessageWriter(parseMessageDefinition(`${type} foo`));
        expect(
          writer.writeMessage({
            foo: expected,
          }),
        ).toEqual(data);
      });
    };

    testNum("int8", 1, -3, (data) => {
      writeInt8(data, -3, 0);
    });
    testNum("uint8", 1, 13, (data) => {
      writeInt8(data, 13, 0);
    });
    testNum("int16", 2, -21, (data) => {
      writeInt16LE(data, -21, 0);
    });
    testNum("uint16", 2, 21, (data) => {
      writeUInt16LE(data, 21, 0);
    });
    testNum("int32", 4, -210010, (data) => {
      writeInt32LE(data, -210010, 0);
    });
    testNum("uint32", 4, 210010, (data) => {
      writeUInt32LE(data, 210010, 0);
    });
    testNum("float32", 4, 5.5, (data) => {
      writeFloatLE(data, 5.5, 0);
    });
    // eslint-disable-next-line no-loss-of-precision
    testNum("float64", 8, 0xdeadbeefcafebabe, (data) => {
      // eslint-disable-next-line no-loss-of-precision
      writeDoubleLE(data, 0xdeadbeefcafebabe, 0);
    });

    it("writes strings", () => {
      const writer = new MessageWriter(parseMessageDefinition("string name"));
      const buff = getStringBytes("test");
      expect(writer.writeMessage({ name: "test" })).toEqual(buff);
    });

    it("writes time", () => {
      const writer = new MessageWriter(parseMessageDefinition("time right_now"));
      const buff = new Uint8Array(8);
      const now = new Date();
      now.setSeconds(31);
      now.setMilliseconds(0);
      const seconds = Math.round(now.getTime() / 1000);
      writeUInt32LE(buff, seconds, 0);
      writeUInt32LE(buff, 1000000, 4);
      now.setMilliseconds(1);
      expect(
        writer.writeMessage({
          right_now: {
            nsec: 1000000,
            sec: seconds,
          },
        }),
      ).toEqual(buff);
    });
  });

  describe("array", () => {
    it("sizes nested fixed-width fields without reading their values", () => {
      const writer = new MessageWriter(
        parseMessageDefinition("test/Item[] items\n===\nMSG: test/Item\nuint16 id\nstring label"),
      );
      const item = {
        get id(): never {
          throw new Error("Unexpected field access");
        },
        label: "abc",
      };
      expect(writer.calculateByteSize({ items: [item] })).toBe(4 + 2 + 4 + 3);
    });

    it("sizes fixed-width elements without reading them", () => {
      const writer = new MessageWriter(parseMessageDefinition("float64[] values\nuint16[3] ids"));
      const values = {
        length: 2,
        get 0(): never {
          throw new Error("Unexpected element access");
        },
      };
      expect(writer.calculateByteSize({ values, ids: [1, 2, 3] })).toBe(4 + 2 * 8 + 3 * 2);
    });

    it("sizes arrays of complex types named like primitives by their fields", () => {
      const writer = new MessageWriter([
        { definitions: [{ name: "items", type: "uint8", isArray: true, isComplex: true }] },
        { name: "uint8", definitions: [{ name: "value", type: "uint16" }] },
      ]);
      const message = { items: [{ value: 513 }] };
      expect(writer.calculateByteSize(message)).toBe(6);
      expect(writer.writeMessage(message)).toEqual(new Uint8Array([1, 0, 0, 0, 1, 2]));
    });

    it("writes variable length string array", () => {
      const writer = new MessageWriter(parseMessageDefinition("string[] names"));
      const buff = concat([
        // variable length array has uint32 as first entry
        new Uint8Array([0x03, 0x00, 0x00, 0x00]),
        getStringBytes("foo"),
        getStringBytes("bar"),
        getStringBytes("baz"),
      ]);
      expect(
        writer.writeMessage({
          names: ["foo", "bar", "baz"],
        }),
      ).toEqual(buff);
    });

    it("writes fixed length arrays", () => {
      const writer1 = new MessageWriter(parseMessageDefinition("string[1] names"));
      const writer2 = new MessageWriter(parseMessageDefinition("string[2] names"));
      const writer3 = new MessageWriter(parseMessageDefinition("string[3] names"));
      expect(
        writer1.writeMessage({
          names: ["foo", "bar", "baz"],
        }),
      ).toEqual(getStringBytes("foo"));
      expect(
        writer2.writeMessage({
          names: ["foo", "bar", "baz"],
        }),
      ).toEqual(concat([getStringBytes("foo"), getStringBytes("bar")]));
      expect(
        writer3.writeMessage({
          names: ["foo", "bar", "baz"],
        }),
      ).toEqual(concat([getStringBytes("foo"), getStringBytes("bar"), getStringBytes("baz")]));
    });

    it("does not write any data for a zero length array", () => {
      const writer = new MessageWriter(parseMessageDefinition("string[] names"));
      const buff = concat([
        // variable length array has uint32 as first entry
        new Uint8Array([0x00, 0x00, 0x00, 0x00]),
      ]);

      const resultBuff = writer.writeMessage({ names: [] });
      expect(resultBuff).toEqual(buff);
    });

    describe("typed arrays", () => {
      it("copies byte views at the current offset and preserves the output bounds", () => {
        const writer = new MessageWriter(parseMessageDefinition("uint8[] values\nuint16 after"));
        const values = Uint8Array.of(0, 1, 2, 255, 0).subarray(1, -1);
        const backing = new Uint8Array(11).fill(99);
        const output = backing.subarray(1, -1);
        writer.writeMessage({ values, after: 1027 }, output);
        expect(backing).toEqual(new Uint8Array([99, 3, 0, 0, 0, 1, 2, 255, 3, 4, 99]));
      });

      it("writes signed bytes up to the output boundary before throwing", () => {
        const writer = new MessageWriter(parseMessageDefinition("int8[3] values"));
        const message = { values: Int8Array.of(-128, -1, 127) };
        expect(writer.writeMessage(message)).toEqual(new Uint8Array([128, 255, 127]));

        const backing = new Uint8Array(4).fill(99);
        expect(() => writer.writeMessage(message, backing.subarray(1, 3))).toThrow(RangeError);
        expect(backing).toEqual(new Uint8Array([99, 128, 255, 99]));
      });

      it("uses the declared length for short and long byte arrays", () => {
        const writer = new MessageWriter(parseMessageDefinition("uint8[2] values\nuint8 after"));
        for (const values of [Uint8Array.of(1), Uint8Array.of(1, 0, 3)]) {
          expect(writer.writeMessage({ values, after: 4 })).toEqual(new Uint8Array([1, 0, 4]));
        }
      });

      it("preserves sequential writes when the input and output overlap", () => {
        const writer = new MessageWriter(parseMessageDefinition("uint8[3] values"));
        const data = Uint8Array.of(1, 2, 3, 4);
        writer.writeMessage({ values: data.subarray(0, 3) }, data.subarray(1));
        expect(data).toEqual(new Uint8Array([1, 1, 1, 1]));
      });

      it("writes a uint8[]", () => {
        const writer = new MessageWriter(parseMessageDefinition("uint8[] values\nuint8 after"));
        const message = { values: Uint8Array.from([1, 2, 3]), after: 4 };
        const result = writer.writeMessage(message);
        const buff = new Uint8Array([0x03, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04]);
        expect(result).toEqual(buff);
      });

      it("writes a uint8[] with a fixed length", () => {
        const writer = new MessageWriter(parseMessageDefinition("uint8[3] values\nuint8 after"));
        const message = { values: Uint8Array.from([1, 2, 3]), after: 4 };
        const result = writer.writeMessage(message);
        const buff = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
        expect(result).toEqual(buff);
      });
    });
  });

  describe("complex types", () => {
    it("writes single complex type", () => {
      const writer = new MessageWriter(
        parseMessageDefinition("string firstName \n string lastName\nuint16 age"),
      );
      const buff = concat([
        getStringBytes("foo"),
        getStringBytes("bar"),
        new Uint8Array([0x05, 0x00]),
      ]);
      const message = {
        firstName: "foo",
        lastName: "bar",
        age: 5,
      };
      expect(writer.writeMessage(message)).toEqual(buff);
    });

    it("writes nested complex types", () => {
      const messageDefinition = `
      string username
      Account account
      ============
      MSG: custom_type/Account
      string name
      uint16 id
      `;
      const writer = new MessageWriter(parseMessageDefinition(messageDefinition));
      const buff = concat([
        getStringBytes("foo"),
        getStringBytes("bar"),
        new Uint8Array([100, 0x00]),
      ]);
      const message = {
        username: "foo",
        account: {
          name: "bar",
          id: 100,
        },
      };
      expect(writer.writeMessage(message)).toEqual(buff);
    });

    it("writes nested complex types with arrays", () => {
      const messageDefinition = `
      string username
      Account[] accounts
      ============
      MSG: custom_type/Account
      string name
      uint16 id
      `;
      const writer = new MessageWriter(parseMessageDefinition(messageDefinition));
      const buff = concat([
        getStringBytes("foo"), // uint32LE length of array (2)
        new Uint8Array([0x02, 0x00, 0x00, 0x00]),
        getStringBytes("bar"),
        new Uint8Array([100, 0x00]),
        getStringBytes("baz"),
        new Uint8Array([101, 0x00]),
      ]);
      const message = {
        username: "foo",
        accounts: [
          {
            name: "bar",
            id: 100,
          },
          {
            name: "baz",
            id: 101,
          },
        ],
      };
      expect(writer.writeMessage(message)).toEqual(buff);
    });

    it("writes complex type with nested arrays", () => {
      const messageDefinition = `
      string username
      Account[] accounts
      ============
      MSG: custom_type/Account
      string name
      uint16 id
      Photo[] photos

      =======
      MSG: custom_type/Photo
      string url
      uint8 id
      `;

      const writer = new MessageWriter(parseMessageDefinition(messageDefinition));
      const buff = concat([
        getStringBytes("foo"), // uint32LE length of Account array (2)
        new Uint8Array([0x02, 0x00, 0x00, 0x00]), // name
        getStringBytes("bar"), // id
        new Uint8Array([100, 0x00]), // uint32LE length of Photo array (3)
        new Uint8Array([0x03, 0x00, 0x00, 0x00]), // photo url
        getStringBytes("http://foo.com"), // photo id
        new Uint8Array([10]), // photo url
        getStringBytes("http://bar.com"), // photo id
        new Uint8Array([12]), // photo url
        getStringBytes("http://zug.com"), // photo id
        new Uint8Array([16]), // next account
        getStringBytes("baz"),
        new Uint8Array([101, 0x00]), // uint32LE length of Photo array (0)
        new Uint8Array([0x00, 0x00, 0x00, 0x00]),
      ]);

      const message = {
        username: "foo",
        accounts: [
          {
            name: "bar",
            id: 100,
            photos: [
              {
                url: "http://foo.com",
                id: 10,
              },
              {
                url: "http://bar.com",
                id: 12,
              },
              {
                url: "http://zug.com",
                id: 16,
              },
            ],
          },
          {
            name: "baz",
            id: 101,
            photos: [],
          },
        ],
      };

      expect(writer.writeMessage(message)).toEqual(buff);
    });

    const withBytesAndBools = `
      byte OK=0
      byte WARN=1
      byte ERROR=2
      byte STALE=3
      byte FOO = 3 # the space exists in some topics
      byte FLOAT64      = 8

      bool level\t\t# level of operation enumerated above

      DiagnosticStatus status

      ================================================================================
      MSG: diagnostic_msgs/DiagnosticStatus
      # This message holds the status of an individual component of the robot.
      #

      # Possible levels of operations
      byte OK=0
      byte WARN=1  # Comment        # FLOATING OUT HERE
      byte ERROR=2
      byte STALE=3

      byte    level # level of operation enumerated above
      string name # a description of the test/component reporting`;

    it("writes bytes and constants", () => {
      const writer = new MessageWriter(parseMessageDefinition(withBytesAndBools));
      const buff = concat([new Uint8Array([0x01]), new Uint8Array([0x00]), getStringBytes("foo")]);

      const message = {
        level: true,
        status: {
          leve: 0,
          name: "foo",
        },
      };

      expect(writer.writeMessage(message)).toEqual(buff);
    });
  });

  describe("calculateByteSize", () => {
    it("with a complex type", () => {
      const messageDefinition = `
      string username
      Account[] accounts
      ============
      MSG: custom_type/Account
      string name
      uint16 id
      bool isActive
      Photo[] photos

      =======
      MSG: custom_type/Photo
      string url
      uint8[] ids
      `;
      const message = {
        username: "foo",
        accounts: [
          {
            name: "bar",
            id: 100,
            isActive: true,
            photos: [
              {
                url: "http://foo.com",
                ids: Uint8Array.from([10, 100]),
              },
              {
                url: "http://bar.com",
                ids: Uint8Array.from([12]),
              },
              {
                url: "http://zug.com",
                ids: Uint8Array.from([]),
              },
            ],
          },
          {
            name: "baz",
            id: 101,
            isActive: false,
            photos: [],
          },
        ],
      };

      const writer = new MessageWriter(parseMessageDefinition(messageDefinition));
      expect(writer.calculateByteSize(message)).toEqual(108);
    });
  });

  it.each([
    "",
    "a",
    "ab",
    "abc",
    "abcd",
    "béta",
    "\xE9",
    "\u0000",
    "\u007f",
    "\u0080",
    "\u07ff",
    "\u0800",
    "\ud800\udc00", // surrogate pair, equivalent to "𐀀" or "\u{10000}"
    "\udbff\udfff", // surrogate pair, equivalent to "\u{10ffff}"
    "\u7fff",
    "\u8000",
    "\u8001",
    "\uffff",
    "\u{10000}",
    "\u{fffff}",
    "\u{100000}",
    "\u{10ffff}",
  ])("handles non-ascii strings", (str) => {
    const defs = parseMessageDefinition("string data");
    const writer = new MessageWriter(defs);
    const reader = new MessageReader(defs);
    const msg = { data: str };
    expect(reader.readMessage(writer.writeMessage(msg))).toEqual(msg);
  });

  it.each([
    "\ud800", // lone high surrogate
    "\udc00", // lone low surrogate
  ])("replaces lone surrogates with replacement character", (str) => {
    const defs = parseMessageDefinition("string data");
    const writer = new MessageWriter(defs);
    const reader = new MessageReader(defs);
    const msg = { data: str };
    expect(reader.readMessage(writer.writeMessage(msg))).toEqual({ data: "\ufffd" });
  });
});
