import net from "net";
import type { AddressInfo } from "net";

import { TcpConnection, TcpConnectionOpts } from "./TcpConnection";
import { TcpSocket } from "./TcpTypes";
import { TcpSocketNode } from "./nodejs/TcpSocketNode";

////////////////////////////////////////////////////////////////////////////////

function hexToUint8Array(hex: string): Uint8Array {
  const match = hex.match(/[\da-f]{2}/gi);
  if (match == undefined) {
    return new Uint8Array();
  }
  return new Uint8Array(
    match.map((h) => {
      return parseInt(h, 16);
    }),
  );
}

const CLIENT_HEADER = new Map<string, string>([
  ["topic", "/turtle1/color_sensor"],
  ["md5sum", "*"],
  ["callerid", "/test"],
  ["type", "turtlesim/Color"],
  ["tcp_nodelay", "1"],
]);

const HEADER = new Map<string, string>([
  ["callerid", "/turtlesim"],
  ["latching", "0"],
  ["md5sum", "353891e354491c51aabe32df673fb446"],
  ["message_definition", "uint8 r\nuint8 g\nuint8 b\n"],
  ["topic", "/turtle1/color_sensor"],
  ["type", "turtlesim/Color"],
]);
const HEADER_DATA = hexToUint8Array(
  "1300000063616c6c657269643d2f747572746c6573696d0a0000006c61746368696e673d30270000006d643573756d3d33353338393165333534343931633531616162653332646636373366623434362b0000006d6573736167655f646566696e6974696f6e3d75696e743820720a75696e743820670a75696e743820620a1b000000746f7069633d2f747572746c65312f636f6c6f725f73656e736f7214000000747970653d747572746c6573696d2f436f6c6f72",
);

function withLengthPrefix(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.byteLength);
  new DataView(out.buffer).setUint32(0, data.byteLength, true);
  out.set(data, 4);
  return out;
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// Connects a TcpConnection to a fake publisher that answers with `header`, and records the
// connection's events. `addListeners` runs before connecting, after the recording listeners
async function connectToPublisher(
  header: Map<string, string>,
  opts: TcpConnectionOpts,
  addListeners?: (connection: TcpConnection) => void,
) {
  let publisher: net.Socket | undefined;
  const server = net.createServer((client) => {
    client.on("data", () => {
      client.write(withLengthPrefix(TcpConnection.SerializeHeader(header)));
      publisher = client;
    });
  });
  await new Promise<void>((resolve) => server.listen(undefined, undefined, undefined, resolve));
  const port = (server.address() as AddressInfo).port;

  const socket = new TcpSocketNode("localhost", port, new net.Socket());
  const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER, undefined, opts);
  const events = {
    headers: 0,
    messages: [] as unknown[],
    rawHeaders: [] as Map<string, string>[],
    rawMessages: [] as number[][],
    errors: [] as string[],
  };
  connection.on("header", () => events.headers++);
  connection.on("message", (msg) => events.messages.push(msg));
  connection.on("rawHeader", (hdr) => events.rawHeaders.push(hdr));
  connection.on("rawMessage", (data) => events.rawMessages.push(Array.from(data)));
  connection.on("error", (err) => events.errors.push(err.message));
  addListeners?.(connection);

  await socket.connect();
  await waitFor(() => connection.header().size > 0);

  return {
    connection,
    events,
    // Sends a message and waits until the connection has received it
    send: async (payload: number[]) => {
      const received = connection.stats().messagesReceived;
      publisher?.write(withLengthPrefix(new Uint8Array(payload)));
      await waitFor(() => connection.stats().messagesReceived > received);
    },
    close: async () => {
      connection.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// A definition the parser rejects, to show raw mode never parses it
const INVALID_HEADER = new Map(HEADER).set("message_definition", "this is ! not valid");

describe("TcpConnection", () => {
  it("ParseHeader", () => {
    const header = TcpConnection.ParseHeader(HEADER_DATA);
    expect(header.size).toEqual(6);
    expect(header).toEqual(HEADER);
  });

  it("SerializeHeader", () => {
    const data = TcpConnection.SerializeHeader(HEADER);
    expect(data).toEqual(HEADER_DATA);
  });

  it("Connects and reads a parsed message", async () => {
    // Create the TCP listening socket
    const server = net.createServer((client) => {
      client.on("data", (fullData) => {
        const data = fullData.subarray(4);
        expect(data.byteLength).toEqual(102);
        expect(TcpConnection.ParseHeader(data)).toEqual(CLIENT_HEADER);

        client.write(new Uint8Array([0xb6, 0x00, 0x00, 0x00]));
        client.write(HEADER_DATA);
        client.write(new Uint8Array([0x03, 0x00, 0x00, 0x00]));
        client.write(new Uint8Array([0x45, 0x56, 0xff]));
      });
      client.on("error", (err) => {
        throw err;
      });
    });
    await new Promise<void>((resolve) => server.listen(undefined, undefined, undefined, resolve));
    const port = (server.address() as AddressInfo).port;

    // Create the client socket
    const tcpSocketCreate = async (options: { host: string; port: number }): Promise<TcpSocket> => {
      return new TcpSocketNode(options.host, options.port, new net.Socket());
    };
    const socket = await tcpSocketCreate({ host: "localhost", port });
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER);
    const p = new Promise((resolve, reject) => {
      connection.on("message", (msg, data: Uint8Array) => {
        expect(data.byteLength).toEqual(3);
        resolve(msg);
      });
      connection.on("error", reject);
    });
    await socket.connect();
    await expect(p).resolves.toEqual({ b: 255, g: 86, r: 69 });

    connection.close();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => {
        if (err != undefined) {
          reject(err);
        } else {
          resolve();
        }
      }),
    );
  });

  it("Starts a new stream with a new header after reconnecting", async () => {
    // Retry without the random backoff jitter
    const random = jest.spyOn(Math, "random").mockReturnValue(0);
    const lengthPrefixed = (data: Uint8Array): Uint8Array => {
      const out = new Uint8Array(4 + data.byteLength);
      new DataView(out.buffer).setUint32(0, data.byteLength, true);
      out.set(data, 4);
      return out;
    };
    // The publisher's second connection sends a different definition, to check that the message
    // reader is rebuilt
    const secondHeader = new Map(HEADER).set(
      "message_definition",
      "uint8 r\nuint8 g\nuint8 b\nuint8 a\n",
    );

    let serverConnections = 0;
    const server = net.createServer((client) => {
      const connectionNumber = ++serverConnections;
      client.on("data", () => {
        if (connectionNumber === 1) {
          client.write(lengthPrefixed(HEADER_DATA));
          client.write(lengthPrefixed(new Uint8Array([1, 2, 3])));
          // The start of a message that never completes, then a dropped connection
          client.write(new Uint8Array([3, 0, 0, 0, 9]), () => client.destroy());
        } else {
          client.write(lengthPrefixed(TcpConnection.SerializeHeader(secondHeader)));
          client.write(lengthPrefixed(new Uint8Array([4, 5, 6, 7])));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(undefined, undefined, undefined, resolve));
    const port = (server.address() as AddressInfo).port;

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER);
    const headers: Map<string, string>[] = [];
    const messages: unknown[] = [];
    const errors: string[] = [];
    connection.on("header", (header) => headers.push(header));
    connection.on("message", (msg) => messages.push(msg));
    connection.on("error", (err) => errors.push(err.message));

    await connection.connect();
    for (let i = 0; i < 200 && messages.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(serverConnections).toEqual(2);
    expect(headers).toEqual([HEADER, secondHeader]);
    expect(messages).toEqual([
      { r: 1, g: 2, b: 3 },
      { r: 4, g: 5, b: 6, a: 7 },
    ]);
    expect(errors).toEqual(["Connection closed unexpectedly"]);
    expect(connection.header()).toEqual(secondHeader);
    // Statistics are cumulative across connections
    expect(connection.stats().messagesReceived).toEqual(2);

    random.mockRestore();
    connection.close();
    await new Promise((resolve) => server.close(resolve));
  });

  it("Reports an unparsable message definition without closing the connection", async () => {
    const header = new Map(HEADER);
    header.set("message_definition", "this is ! not a valid definition");

    let serverConnections = 0;
    const server = net.createServer((client) => {
      serverConnections++;
      client.on("data", () => {
        const serializedHeader = TcpConnection.SerializeHeader(header);
        const lengthPrefix = new Uint8Array(4);
        new DataView(lengthPrefix.buffer).setUint32(0, serializedHeader.byteLength, true);
        client.write(lengthPrefix);
        client.write(serializedHeader);
        client.write(new Uint8Array([0x03, 0x00, 0x00, 0x00, 0x45, 0x56, 0xff]));
        client.write(new Uint8Array([0x03, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03]));
      });
    });
    await new Promise<void>((resolve) => server.listen(undefined, undefined, undefined, resolve));
    const port = (server.address() as AddressInfo).port;

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER);
    const errors: Error[] = [];
    const onHeader = jest.fn();
    const onMessage = jest.fn();
    connection.on("error", (err) => errors.push(err));
    connection.on("header", onHeader);
    connection.on("message", onMessage);

    await socket.connect();

    // Both messages arrive on the original connection, even though they can't be decoded
    for (let i = 0; i < 100 && connection.stats().messagesReceived < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(connection.stats().messagesReceived).toEqual(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain("invalid syntax");
    expect(onHeader).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    expect(connection.messageReader()).toBeUndefined();
    expect(connection.header()).toEqual(header);
    expect(connection.connected()).toBe(true);
    expect(connection.retries).toEqual(0);
    expect(serverConnections).toEqual(1);

    connection.close();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => {
        if (err != undefined) {
          reject(err);
        } else {
          resolve();
        }
      }),
    );
  });

  it("Forwards raw headers and messages without decoding", async () => {
    const { connection, events, send, close } = await connectToPublisher(INVALID_HEADER, {
      decode: false,
      raw: true,
    });
    await send([0x45]);
    await send([1, 2, 3, 4, 5]);

    expect(events.rawHeaders).toEqual([INVALID_HEADER]);
    expect(events.rawMessages).toEqual([[0x45], [1, 2, 3, 4, 5]]);
    expect(events).toMatchObject({ headers: 0, messages: [], errors: [] });
    expect(connection.messageReader()).toBeUndefined();
    await close();
  });

  it("Emits raw events alongside decoded messages", async () => {
    const { events, send, close } = await connectToPublisher(HEADER, { raw: true });
    await send([1, 2, 3]);

    expect(events.rawMessages).toEqual([[1, 2, 3]]);
    expect(events).toMatchObject({ headers: 1, messages: [{ r: 1, g: 2, b: 3 }], errors: [] });
    await close();
  });

  it("Reports messages that can't be decoded without closing the connection", async () => {
    const { connection, events, send, close } = await connectToPublisher(HEADER, {});
    await send([1]); // Too short for the three uint8 fields
    await send([1, 2, 3]);

    expect(events.errors).toHaveLength(1);
    expect(events.messages).toEqual([{ r: 1, g: 2, b: 3 }]);
    expect(connection.connected()).toBe(true);
    await close();
  });

  it("Emits raw events only once enabled", async () => {
    const { connection, events, send, close } = await connectToPublisher(HEADER, {});
    await send([1, 2, 3]);
    connection.enableRaw();
    await send([4, 5, 6]);

    // The header arrived before raw events were enabled, so no "rawHeader" event is emitted
    expect(events.rawHeaders).toEqual([]);
    expect(events.rawMessages).toEqual([[4, 5, 6]]);
    expect(events.messages).toEqual([
      { r: 1, g: 2, b: 3 },
      { r: 4, g: 5, b: 6 },
    ]);
    await close();
  });

  it("Reports raw listener exceptions as errors without closing the connection", async () => {
    const { connection, events, send, close } = await connectToPublisher(
      HEADER,
      { decode: false, raw: true },
      (conn) => {
        conn.on("rawHeader", () => {
          throw new Error("header listener failed");
        });
        conn.on("rawMessage", (data) => {
          if (data[0] === 2) {
            throw new Error("message listener failed");
          }
        });
      },
    );
    await send([1]);
    await send([2]);
    await send([3]);

    expect(events.rawMessages).toEqual([[1], [2], [3]]);
    expect(events.errors).toEqual(["header listener failed", "message listener failed"]);
    expect(connection.connected()).toBe(true);
    expect(connection.retries).toEqual(0);
    await close();
  });

  it("Decodes messages received after decoding is enabled", async () => {
    const { connection, events, send, close } = await connectToPublisher(HEADER, {
      decode: false,
      raw: true,
    });
    await send([1, 2, 3]);
    connection.enableDecoding();
    await send([4, 5, 6]);

    expect(events.rawMessages).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    // The header arrived before decoding was enabled, so no "header" event is emitted for it
    expect(events).toMatchObject({ headers: 0, messages: [{ r: 4, g: 5, b: 6 }], errors: [] });
    await close();
  });

  it("Reports an unparsable definition when decoding is enabled late", async () => {
    const { connection, events, send, close } = await connectToPublisher(INVALID_HEADER, {
      decode: false,
      raw: true,
    });
    await send([1]);
    expect(() => {
      connection.enableDecoding();
    }).not.toThrow();
    await send([2]);

    expect(events.rawMessages).toEqual([[1], [2]]);
    expect(events.errors).toEqual([expect.stringContaining("invalid syntax")]);
    expect(events.messages).toEqual([]);
    expect(connection.connected()).toBe(true);
    await close();
  });

  it("Emits a new rawHeader and no stale bytes after reconnecting", async () => {
    // Retry without the random backoff jitter
    const random = jest.spyOn(Math, "random").mockReturnValue(0);
    let serverConnections = 0;
    const server = net.createServer((client) => {
      const connectionNumber = ++serverConnections;
      client.on("data", () => {
        client.write(withLengthPrefix(HEADER_DATA));
        client.write(withLengthPrefix(new Uint8Array([connectionNumber])));
        if (connectionNumber === 1) {
          // The start of a message that never completes, then a dropped connection
          client.write(new Uint8Array([3, 0, 0, 0, 9]), () => client.destroy());
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(undefined, undefined, undefined, resolve));
    const port = (server.address() as AddressInfo).port;

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER, undefined, {
      decode: false,
      raw: true,
    });
    const rawHeaders: Map<string, string>[] = [];
    const rawMessages: number[][] = [];
    connection.on("rawHeader", (header) => rawHeaders.push(header));
    connection.on("rawMessage", (data) => rawMessages.push(Array.from(data)));

    await connection.connect();
    await waitFor(() => rawMessages.length >= 2);

    expect(serverConnections).toEqual(2);
    expect(rawHeaders).toEqual([HEADER, HEADER]);
    expect(rawMessages).toEqual([[1], [2]]);

    random.mockRestore();
    connection.close();
    await new Promise((resolve) => server.close(resolve));
  });
});
