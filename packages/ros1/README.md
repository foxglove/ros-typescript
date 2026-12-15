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

Pass `raw: true` to `subscribe()` to forward or record serialized messages. The subscription then emits:

- `rawHeader(header, publisher)`: once per publisher connection, with the TCPROS header. The message definition is `header.get("message_definition")`, unparsed.
- `rawMessage(data, publisher)`: the serialized bytes of each message. Treat `data` as read-only: raw listeners run before the message is deserialized from the same bytes, so changing them would change the decoded message. `data` can also be a view into a larger buffer, so use `data.slice()` to keep a copy.

A raw subscription doesn't parse the message definition or deserialize messages, and emits no `header` or `message` events.

```ts
const sub = rosNode.subscribe({ topic: "/chatter", dataType: "std_msgs/String", raw: true });
sub.on("rawMessage", (data, publisher) => {
  // Forward the serialized bytes
});
```

A topic has one subscription per node, shared by raw and decoded subscribers. Raw events are emitted once any `subscribe()` call for the topic passes `raw: true`, and messages are decoded once any call doesn't. Neither switches back off. A subscriber that joins after a connection's header arrived gets events from the next message, without a `header` or `rawHeader` event for that connection: read `publisher.connection.header()` instead.

An exception thrown by a `rawHeader`, `rawMessage` or `message` listener is emitted as an `error` event and doesn't close the connection.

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
