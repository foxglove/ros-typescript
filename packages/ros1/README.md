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

Pass `raw: true` to `subscribe()` to receive serialized message bytes without deserializing them, for example to forward messages to another process or record them. Raw subscriptions never call `MessageReader.readMessage()`, do not parse the message definition, and do not create a `MessageReader`. Instead of `header` and `message` events, they emit:

- `rawHeader`: `(header, publisher)` once per publisher connection, with the TCPROS connection header as a `Map`. The unparsed message definition is `header.get("message_definition")`, which is `undefined` if the publisher didn't send one.
- `rawMessage`: `(data, publisher)` for each message, with the serialized message bytes. The bytes can be a view into a larger buffer, so use `data.slice()` if you need a standalone copy.

```ts
const sub = rosNode.subscribe({
  topic: "/turtle1/color_sensor",
  dataType: "turtlesim/Color",
  raw: true,
});

sub.on("rawHeader", (header, pub) => {
  const messageDefinition = header.get("message_definition");
  console.log(`${header.get("type")} from ${pub.connection.getTransportInfo()}`);
});

sub.on("rawMessage", (data, pub) => {
  // Forward the serialized bytes
});
```

If a `rawHeader` or `rawMessage` listener throws, the subscription emits the exception as an `error` event and keeps the connection open.

A topic has a single subscription per node, so subscribing to a topic again with a different `raw` value throws.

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
