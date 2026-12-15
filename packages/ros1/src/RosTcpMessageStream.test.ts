import { RosTcpMessageStream } from "./RosTcpMessageStream";

describe("RosTcpMessageStream", () => {
  it("decodes an empty message", () => {
    const stream = new RosTcpMessageStream();

    let curMsg: Uint8Array | undefined;
    stream.on("message", (msg) => (curMsg = msg));

    stream.addData(new Uint8Array());
    expect(curMsg).toBeUndefined();

    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toEqual(new Uint8Array());
  });

  it("decodes small messages", () => {
    const stream = new RosTcpMessageStream();

    let curMsg: Uint8Array | undefined;
    stream.on("message", (msg) => (curMsg = msg));

    stream.addData(new Uint8Array());
    expect(curMsg).toBeUndefined();

    stream.addData(new Uint8Array([1]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([42]));
    expect(curMsg).toEqual(new Uint8Array([42]));
    curMsg = undefined;

    stream.addData(new Uint8Array([2]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0, 0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0, 43, 44]));
    expect(curMsg).toEqual(new Uint8Array([43, 44]));
    curMsg = undefined;

    stream.addData(new Uint8Array([3]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0]));
    expect(curMsg).toBeUndefined();
    stream.addData(new Uint8Array([0, 0, 45]));
    stream.addData(new Uint8Array([46, 47, 1]));
    expect(curMsg).toEqual(new Uint8Array([45, 46, 47]));
    curMsg = undefined;

    stream.addData(new Uint8Array([0, 0, 0, 48, 0]));
    expect(curMsg).toEqual(new Uint8Array([48]));
    curMsg = undefined;

    stream.addData(new Uint8Array([0, 0, 0]));
    expect(curMsg).toEqual(new Uint8Array([]));
  });

  it("ignores bytes past the end of a chunk view", () => {
    // Chunks can be views into a larger buffer, such as Node.js Buffers allocated from a shared
    // pool. Bytes outside of each view must not leak into decoded messages.
    const stream = new RosTcpMessageStream();

    const messages: Uint8Array[] = [];
    stream.on("message", (msg) => messages.push(msg.slice()));

    const view = (bytes: number[], trailing: number[]): Uint8Array => {
      const backing = new Uint8Array([...bytes, ...trailing]);
      return new Uint8Array(backing.buffer, 0, bytes.length);
    };

    // A message split across chunks, followed by a length prefix split across chunks
    stream.addData(view([3, 0, 0, 0, 45], [0xff, 0xff, 0xff]));
    stream.addData(view([46], [0xee]));
    stream.addData(view([47, 2, 0], [0xdd, 0xdd]));
    stream.addData(view([0, 0, 48], [0xcc]));
    stream.addData(view([49], [0xbb, 0xbb]));

    expect(messages).toEqual([new Uint8Array([45, 46, 47]), new Uint8Array([48, 49])]);
  });

  it("emits plain Uint8Arrays for Node.js Buffer chunks", () => {
    const stream = new RosTcpMessageStream();

    const messages: Uint8Array[] = [];
    stream.on("message", (msg) => messages.push(msg));

    stream.addData(Buffer.from([2, 0, 0, 0, 42, 43]));

    expect(messages).toHaveLength(1);
    expect(Buffer.isBuffer(messages[0])).toBe(false);
    expect(Array.from(messages[0]!)).toEqual([42, 43]);
  });

  it("fails on invalid stream data", () => {
    // 1000000001 === 0x3B9ACA01
    expect(() => {
      new RosTcpMessageStream().addData(new Uint8Array([0x01, 0xca, 0x9a, 0x3b]));
    }).toThrow();
    expect(() => {
      new RosTcpMessageStream().addData(new Uint8Array([0x00, 0xca, 0x9a, 0x3b]));
    }).not.toThrow();
  });
});
