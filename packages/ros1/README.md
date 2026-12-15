# @foxglove/ros1

> _Standalone TypeScript implementation of the ROS 1 (Robot Operating System) protocol with a pluggable transport layer_

[![npm version](https://img.shields.io/npm/v/@foxglove/ros1.svg?style=flat)](https://www.npmjs.com/package/@foxglove/ros1)

## Usage

```Typescript
// An example client that connects to the ROS1 turtlesim node

import { RosNode } from "@foxglove/ros1";
import { getEnvVar, getHostname, getNetworkInterfaces, getPid, TcpSocketNode } from "@foxglove/ros1/nodejs";
import { HttpServerNodejs } from "@foxglove/xmlrpc/nodejs";

async function main() {
  const name = "/testclient";
  let rosNode: RosNode | undefined;

  try {
    rosNode = new RosNode({
      name,
      rosMasterUri: getEnvVar("ROS_MASTER_URI") ?? "http://localhost:11311/",
      hostname: RosNode.GetRosHostname(getEnvVar, getHostname, getNetworkInterfaces),
      pid: getPid(),
      httpServer: new HttpServerNodejs(),
      tcpSocketCreate: TcpSocketNode.Create,
      log: console,
    });

    await rosNode.start();

    const params = await rosNode.subscribeAllParams();
    console.dir(params);

    const sub = rosNode.subscribe({
      topic: "/turtle1/color_sensor",
      dataType: "turtlesim/Color",
    });

    sub.on("message", (msg, data, pub) => {
      console.log(
        `[MSG] ${JSON.stringify(msg)} (${
          data.byteLength
        } bytes from ${pub.connection.getTransportInfo()})`,
      );
    });

    await new Promise((resolve) => setTimeout(resolve, 1000));

    console.dir(sub.getStats());
  } catch (err) {
    const msg = (err as Error).stack ?? `${err}`;
    console.error(msg);
  } finally {
    rosNode?.shutdown();
  }
}

void main();
```

### Raw subscriptions

Every subscription emits the serialized form of what it receives, which is useful for forwarding messages to another process or recording them:

- `rawHeader`: `(header, publisher)` once per publisher connection, with the TCPROS connection header as a `Map`. The unparsed message definition is `header.get("message_definition")`, which is `undefined` if the publisher didn't send one.
- `rawMessage`: `(data, publisher)` for each message, with the serialized message bytes. The bytes can be a view into a larger buffer, so use `data.slice()` if you need a standalone copy.

Pass `raw: true` to `subscribe()` if you only need these events. The subscription then does not parse the message definition, create a `MessageReader`, or call `MessageReader.readMessage()`, and it emits no `header` or `message` events.

```ts
const sub = rosNode.subscribe({
  topic: "/turtle1/color_sensor",
  dataType: "turtlesim/Color",
  raw: true,
});

sub.on("rawHeader", (header, pub) => {
  const messageDefinition = header.get("message_definition");
  console.log(
    `${header.get("type")} from ${pub.connection.getTransportInfo()}: ${messageDefinition}`,
  );
});

sub.on("rawMessage", (data, pub) => {
  // Forward the serialized bytes
});
```

A node has one subscription per topic, shared by every `subscribe()` call for that topic, so raw and decoded subscribers can share a topic:

- A raw subscriber that joins a decoded subscription gets `rawHeader` and `rawMessage` events. Decoding continues.
- A decoded subscriber that joins a raw subscription turns decoding on, and stays on until the topic is unsubscribed. `message` events start with the next message. A `header` event is not emitted for publisher connections whose header already arrived. Read `publisher.connection.messageDefinition()` instead.

If a `rawHeader` or `rawMessage` listener throws, the subscription emits the exception as an `error` event and keeps the connection open. If decoding is turned on after a connection's header arrived and its message definition can't be parsed, the subscription emits an `error` event and keeps emitting `rawMessage` events, but no `message` events.

### Test

`yarn test`

## License

@foxglove/ros1 is licensed under the [MIT License](https://opensource.org/licenses/MIT).

## Releasing

1. Run `yarn version --[major|minor|patch]` to bump version
2. Run `git push && git push --tags` to push new tag
3. GitHub Actions will take care of the rest

## Stay in touch

Join our [Discord community](https://foxglove.dev/chat) to ask questions, share feedback, and stay up to date on what our team is working on.
