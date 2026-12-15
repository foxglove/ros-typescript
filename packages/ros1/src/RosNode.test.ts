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

    const received = new Promise<[unknown, Uint8Array, PublisherLink]>((r) => {
      nodeA
        .subscribe({ topic: "/a", dataType: "std_msgs/Bool" })
        .on("message", (msg, data, pub) => {
          r([msg, data, pub]);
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

  it("Subscribes in raw mode without deserializing messages", async () => {
    const rosMaster = new RosMaster(new HttpServerNodejs());
    await rosMaster.start("localhost");
    const rosMasterUri = rosMaster.url()!;

    const makeNode = async (name: string, pid: number) =>
      new RosNode({
        name,
        hostname: "localhost",
        pid,
        rosMasterUri,
        httpServer: new HttpServerNodejs(),
        tcpSocketCreate: TcpSocketNode.Create,
        tcpServer: await TcpServerNode.Listen({ host: "localhost" }),
      });
    const nodeA = await makeNode("/nodeA", 1);
    const nodeB = await makeNode("/nodeB", 2);
    const errors: Error[] = [];
    nodeA.on("error", (err) => errors.push(err));
    nodeB.on("error", (err) => errors.push(err));

    await nodeA.start();

    const subscription = nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool", raw: true });
    expect(subscription.raw).toBe(true);
    expect(nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool", raw: true })).toBe(
      subscription,
    );
    expect(() => nodeA.subscribe({ topic: "/a", dataType: "std_msgs/Bool" })).toThrow(
      "Cannot subscribe to /a with raw=false, an existing subscription has raw=true",
    );

    const onHeader = jest.fn();
    const onMessage = jest.fn();
    subscription.on("header", onHeader);
    subscription.on("message", onMessage);
    const rawHeader = new Promise<[Map<string, string>, string, PublisherLink]>((r) => {
      subscription.on("rawHeader", (header, def, pub) => {
        r([header, def, pub]);
      });
    });
    const rawMessage = new Promise<[Uint8Array, PublisherLink]>((r) => {
      subscription.on("rawMessage", (data, pub) => {
        r([data, pub]);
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

    const [header, messageDefinitionText, headerPub] = await rawHeader;
    expect(header.get("type")).toEqual("std_msgs/Bool");
    expect(header.get("message_definition")).toEqual("bool data");
    expect(messageDefinitionText).toEqual("bool data");

    const [data, pub] = await rawMessage;
    expect(Array.from(data)).toEqual([1]);
    expect(pub).toBe(headerPub);
    expect(pub.connection.header().get("message_definition")).toEqual("bool data");
    expect(pub.connection.messageReader()).toBeUndefined();
    expect(pub.connection.stats().messagesReceived).toEqual(1);

    expect(onHeader).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();

    nodeB.shutdown();
    nodeA.shutdown();
    await new Promise((r) => setTimeout(r, 100));
    rosMaster.close();

    expect(errors).toEqual([]);
  });
});
