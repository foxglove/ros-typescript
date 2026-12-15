import { HttpServerNodejs } from "@foxglove/xmlrpc/nodejs";

import { PublisherLink } from "./PublisherLink";
import { RosMaster } from "./RosMaster";
import { ParamUpdateArgs, RosNode } from "./RosNode";
import { TcpServerNode } from "./nodejs/TcpServerNode";
import { TcpSocketNode } from "./nodejs/TcpSocketNode";

describe("RosNode", () => {
  it("Publishes and subscribes to topics and parameters", async () => {
    const rosMaster = new RosMaster(new HttpServerNodejs());
    await rosMaster.start("localhost");
    const rosMasterUri = rosMaster.url()!;
    expect(typeof rosMasterUri).toBe("string");

    let errA: Error | undefined;
    let errB: Error | undefined;

    const nodeA = new RosNode({
      name: "/nodeA",
      hostname: "localhost",
      pid: 1,
      rosMasterUri,
      httpServer: new HttpServerNodejs(),
      tcpSocketCreate: TcpSocketNode.Create,
      tcpServer: await TcpServerNode.Listen({ host: "localhost" }),
    });
    nodeA.on("error", (err) => (errA = err));

    const nodeB = new RosNode({
      name: "/nodeB",
      hostname: "localhost",
      pid: 2,
      rosMasterUri,
      httpServer: new HttpServerNodejs(),
      tcpSocketCreate: TcpSocketNode.Create,
      tcpServer: await TcpServerNode.Listen({ host: "localhost" }),
    });
    nodeB.on("error", (err) => (errB = err));

    await nodeA.start();

    const subscription = nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool" });
    const received = new Promise<[unknown, Uint8Array, PublisherLink]>((r) => {
      subscription.on("message", (msg, data, pub) => {
        r([msg, data, pub]);
      });
    });

    // A raw subscriber shares the decoded subscription without turning decoding off
    const rawSubscription = nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool", raw: true });
    expect(rawSubscription).toBe(subscription);
    expect(subscription.decoding()).toBe(true);
    const receivedRaw = new Promise<Uint8Array>((r) => {
      rawSubscription.on("rawMessage", (data) => {
        r(data);
      });
    });

    await nodeB.start();
    await nodeB.advertise({
      topic: "/a",
      dataType: "std_msgs/Bool",
      messageDefinitionText: "bool data",
      latching: true,
    });
    await nodeB.publish("/a", { data: true });

    const [msg, data, pub] = await received;
    expect((msg as { data: boolean }).data).toEqual(true);
    expect(data).toHaveLength(1);
    expect(Array.from(await receivedRaw)).toEqual([1]);
    expect(pub.connection.connected()).toEqual(true);
    expect(pub.connection.getTransportInfo().startsWith("TCPROS connection on port ")).toBe(true);
    expect(pub.connection.stats().bytesReceived).toEqual(143);
    expect(pub.connection.transportType()).toEqual("TCPROS");
    expect(pub.connectionId).toEqual(0);
    expect(pub.subscription.md5sum).toEqual("*");
    expect(pub.subscription.publishers().size).toEqual(1);
    expect(pub.subscription.receivedBytes()).toEqual(143);

    const initParamValue = await nodeB.subscribeParam("a");
    expect(initParamValue).toBeUndefined();
    const paramUpdated = new Promise<ParamUpdateArgs>((r) => {
      nodeB.on("paramUpdate", (args) => {
        r(args);
      });
    });

    await nodeA.setParameter("a", 42);

    const args = await paramUpdated;
    expect(args.callerId).toEqual("/nodeA");
    expect(args.key).toEqual("a");
    expect(args.value).toEqual(42);
    expect(args.prevValue).toBeUndefined();

    nodeB.shutdown();
    nodeA.shutdown();
    await new Promise((r) => setTimeout(r, 100));
    rosMaster.close();

    expect(errA).toBeUndefined();
    expect(errB).toBeUndefined();
  });

  it("Enables decoding when a decoded subscriber joins a raw subscription", async () => {
    const rosMaster = new RosMaster(new HttpServerNodejs());
    await rosMaster.start("localhost");
    const errors: Error[] = [];
    const makeNode = async (name: string, pid: number) => {
      const node = new RosNode({
        name,
        hostname: "localhost",
        pid,
        rosMasterUri: rosMaster.url()!,
        httpServer: new HttpServerNodejs(),
        tcpSocketCreate: TcpSocketNode.Create,
        tcpServer: await TcpServerNode.Listen({ host: "localhost" }),
      });
      node.on("error", (err) => errors.push(err));
      await node.start();
      return node;
    };
    const nodeA = await makeNode("/nodeA", 1);
    const nodeB = await makeNode("/nodeB", 2);

    const subscription = nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool", raw: true });
    const rawHeaders: Map<string, string>[] = [];
    const rawMessages: number[][] = [];
    const messages: unknown[] = [];
    const onHeader = jest.fn();
    subscription.on("rawHeader", (header) => rawHeaders.push(header));
    subscription.on("rawMessage", (data) => rawMessages.push(Array.from(data)));
    subscription.on("message", (msg) => messages.push(msg));
    subscription.on("header", onHeader);

    const waitForRawMessages = async (count: number) => {
      for (let i = 0; i < 200 && rawMessages.length < count; i++) {
        await new Promise((r) => setTimeout(r, 5));
      }
    };

    await nodeB.advertise({
      topic: "/a",
      dataType: "std_msgs/Bool",
      messageDefinitionText: "bool data",
      latching: true,
    });
    await nodeB.publish("/a", { data: true });
    await waitForRawMessages(1);
    expect(rawHeaders[0]?.get("message_definition")).toEqual("bool data");
    expect(messages).toEqual([]);

    expect(nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool" })).toBe(subscription);
    expect(subscription.decoding()).toBe(true);
    await nodeB.publish("/a", { data: false });
    await waitForRawMessages(2);

    expect(rawMessages).toEqual([[1], [0]]);
    expect(messages).toEqual([{ data: false }]);
    expect(onHeader).not.toHaveBeenCalled();

    nodeB.shutdown();
    nodeA.shutdown();
    await new Promise((r) => setTimeout(r, 100));
    rosMaster.close();
    expect(errors).toEqual([]);
  });
});
