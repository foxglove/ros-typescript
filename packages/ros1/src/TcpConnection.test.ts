import net from "net";
import type { AddressInfo } from "net";

import { TcpConnection } from "./TcpConnection";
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

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(undefined, undefined, undefined, resolve));
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: net.Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => {
      if (err != undefined) {
        reject(err);
      } else {
        resolve();
      }
    }),
  );
}

function withLengthPrefix(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.byteLength);
  new DataView(out.buffer).setUint32(0, data.byteLength, true);
  out.set(data, 4);
  return out;
}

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

  it("Forwards raw headers and message bytes without deserializing", async () => {
    // A message definition that cannot be parsed and a payload that does not match it. Both
    // would fail in the default mode, so this verifies raw mode skips parsing and decoding.
    const messageDefinitionText = "this is ! not a valid definition";
    const header = new Map<string, string>([
      ["callerid", "/turtlesim"],
      ["md5sum", "353891e354491c51aabe32df673fb446"],
      ["message_definition", messageDefinitionText],
      ["topic", "/turtle1/color_sensor"],
      ["type", "turtlesim/Color"],
    ]);
    const payloads = [new Uint8Array([0x45]), new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05])];

    const server = net.createServer((client) => {
      client.on("data", () => {
        client.write(withLengthPrefix(TcpConnection.SerializeHeader(header)));
        for (const payload of payloads) {
          client.write(withLengthPrefix(payload));
        }
      });
    });
    const port = await listen(server);

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER, undefined, {
      decode: false,
    });
    expect(connection.decoding()).toBe(false);

    const onHeader = jest.fn();
    const onMessage = jest.fn();
    const onError = jest.fn();
    connection.on("header", onHeader);
    connection.on("message", onMessage);
    connection.on("error", onError);

    const rawHeader = new Promise<Map<string, string>>((resolve) => {
      connection.on("rawHeader", resolve);
    });
    const rawMessages = new Promise<Uint8Array[]>((resolve) => {
      const received: Uint8Array[] = [];
      connection.on("rawMessage", (data) => {
        received.push(data.slice());
        if (received.length === payloads.length) {
          resolve(received);
        }
      });
    });

    await socket.connect();

    const receivedHeader = await rawHeader;
    expect(receivedHeader).toEqual(header);
    expect(receivedHeader.get("message_definition")).toEqual(messageDefinitionText);
    expect(await rawMessages).toEqual(payloads);

    expect(connection.header()).toEqual(header);
    expect(connection.messageDefinition()).toEqual([]);
    expect(connection.messageReader()).toBeUndefined();
    expect(connection.stats().messagesReceived).toEqual(2);
    expect(onHeader).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    connection.close();
    await closeServer(server);
  });

  it("Reports raw listener exceptions as errors without closing the connection", async () => {
    const payloads = [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])];

    const server = net.createServer((client) => {
      client.on("data", () => {
        client.write(withLengthPrefix(TcpConnection.SerializeHeader(HEADER)));
        for (const payload of payloads) {
          client.write(withLengthPrefix(payload));
        }
      });
    });
    const port = await listen(server);

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER, undefined, {
      decode: false,
    });

    const errors: Error[] = [];
    connection.on("error", (err) => errors.push(err));
    connection.on("rawHeader", () => {
      throw new Error("header listener failed");
    });
    const rawMessages = new Promise<number[]>((resolve) => {
      const received: number[] = [];
      connection.on("rawMessage", (data) => {
        received.push(data[0]!);
        if (received.length === payloads.length) {
          resolve(received);
        }
        if (data[0] === 2) {
          throw new Error("message listener failed");
        }
      });
    });

    await socket.connect();

    // Every message after the throwing listeners is still delivered on the same connection
    expect(await rawMessages).toEqual([1, 2, 3]);
    expect(errors.map((err) => err.message)).toEqual([
      "header listener failed",
      "message listener failed",
    ]);
    expect(connection.connected()).toBe(true);
    expect(connection.retries).toEqual(0);

    connection.close();
    await closeServer(server);
  });

  it("Reports an unparsable definition when decoding is enabled after the header", async () => {
    const header = new Map(HEADER);
    header.set("message_definition", "this is ! not a valid definition");
    const payloads = [new Uint8Array([1]), new Uint8Array([2])];

    const server = net.createServer((client) => {
      client.on("data", () => {
        client.write(withLengthPrefix(TcpConnection.SerializeHeader(header)));
        client.write(withLengthPrefix(payloads[0]!));
        // Send the second message only after decoding has been enabled
        setTimeout(() => {
          client.write(withLengthPrefix(payloads[1]!));
        }, 50);
      });
    });
    const port = await listen(server);

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER, undefined, {
      decode: false,
    });

    const errors: Error[] = [];
    const onHeader = jest.fn();
    const onMessage = jest.fn();
    connection.on("error", (err) => errors.push(err));
    connection.on("header", onHeader);
    connection.on("message", onMessage);
    let rawMessageReceived: (() => void) | undefined;
    const rawMessages: number[] = [];
    connection.on("rawMessage", (data) => {
      rawMessages.push(data[0]!);
      rawMessageReceived?.();
    });
    const nextRawMessage = async (): Promise<void> => {
      await new Promise<void>((resolve) => {
        rawMessageReceived = resolve;
      });
    };

    const firstRawMessage = nextRawMessage();
    await socket.connect();
    await firstRawMessage;

    const secondRawMessage = nextRawMessage();
    expect(() => {
      connection.enableDecoding();
    }).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toContain("invalid syntax");
    expect(connection.messageReader()).toBeUndefined();

    await secondRawMessage;
    expect(rawMessages).toEqual([1, 2]);
    expect(errors).toHaveLength(1);
    expect(onHeader).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    expect(connection.connected()).toBe(true);
    expect(connection.retries).toEqual(0);

    connection.close();
    await closeServer(server);
  });

  it("Starts decoding messages when decoding is enabled after the header", async () => {
    let resolveServerClient: ((client: net.Socket) => void) | undefined;
    const serverClient = new Promise<net.Socket>((resolve) => {
      resolveServerClient = resolve;
    });
    const server = net.createServer((client) => {
      client.on("data", () => {
        client.write(withLengthPrefix(HEADER_DATA));
        client.write(withLengthPrefix(new Uint8Array([1, 2, 3])));
        resolveServerClient?.(client);
      });
    });
    const port = await listen(server);

    const socket = new TcpSocketNode("localhost", port, new net.Socket());
    const connection = new TcpConnection(socket, "localhost", port, CLIENT_HEADER, undefined, {
      decode: false,
    });

    const errors: Error[] = [];
    const onHeader = jest.fn();
    const messages: unknown[] = [];
    const rawMessages: number[][] = [];
    connection.on("error", (err) => errors.push(err));
    connection.on("header", onHeader);
    connection.on("message", (msg) => {
      messages.push(msg);
    });
    let rawMessageReceived: (() => void) | undefined;
    connection.on("rawMessage", (data) => {
      rawMessages.push(Array.from(data));
      rawMessageReceived?.();
    });
    const nextRawMessage = async (): Promise<void> => {
      await new Promise<void>((resolve) => {
        rawMessageReceived = resolve;
      });
    };

    const firstRawMessage = nextRawMessage();
    await socket.connect();
    const client = await serverClient;
    await firstRawMessage;
    expect(messages).toEqual([]);
    expect(connection.messageReader()).toBeUndefined();

    connection.enableDecoding();
    expect(connection.decoding()).toBe(true);
    expect(connection.messageReader()).toBeDefined();
    expect(connection.messageDefinition()).toHaveLength(1);

    const secondRawMessage = nextRawMessage();
    client.write(withLengthPrefix(new Uint8Array([4, 5, 6])));
    await secondRawMessage;

    expect(rawMessages).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    // Only the message received after enableDecoding() is decoded. The header arrived before
    // decoding was enabled, so no "header" event is emitted for it
    expect(messages).toEqual([{ r: 4, g: 5, b: 6 }]);
    expect(onHeader).not.toHaveBeenCalled();
    expect(errors).toEqual([]);

    connection.close();
    await closeServer(server);
  });
});
