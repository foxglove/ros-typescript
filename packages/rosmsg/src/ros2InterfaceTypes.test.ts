import { parse } from "./parse";
import { addRos2InterfaceTypes } from "./ros2InterfaceTypes";

const DELIMITER = "=".repeat(80);

const TRIGGER_SCHEMA = [DELIMITER, "SRV: std_srvs/srv/Trigger", "---", "bool success"].join("\n");
const FIBONACCI_SCHEMA = [
  DELIMITER,
  "ACTION: example_msgs/action/Fibonacci",
  "int32 order",
  "---",
  "int32[] sequence",
  "---",
  "int32[] partial_sequence",
].join("\n");

const names = (typeName: string, schema: string) =>
  addRos2InterfaceTypes(typeName, parse(schema, { ros2: true })).map(
    (definition) => definition.name,
  );

describe("addRos2InterfaceTypes", () => {
  it.each([
    ["std_srvs/srv/Trigger_Event", TRIGGER_SCHEMA, "service_msgs/msg/ServiceEventInfo"],
    [
      "example_msgs/action/Fibonacci_SendGoal_Event",
      FIBONACCI_SCHEMA,
      "example_msgs/action/Fibonacci_SendGoal_Request",
    ],
    [
      "example_msgs/action/Fibonacci_GetResult_Event",
      FIBONACCI_SCHEMA,
      "example_msgs/action/Fibonacci_GetResult_Response",
    ],
    [
      "example_msgs/action/Fibonacci_FeedbackMessage",
      FIBONACCI_SCHEMA,
      "unique_identifier_msgs/msg/UUID",
    ],
  ])("adds %s as the root type", (typeName, schema, addedDependency) => {
    const result = names(typeName, schema);
    expect(result[0]).toEqual(typeName);
    expect(result).toContain(addedDependency);
  });

  it.each([
    ["a regular message type", "std_msgs/msg/String", "string data"],
    [
      "a service event recorded with its own definition",
      "example_msgs/srv/Other_Event",
      "service_msgs/ServiceEventInfo info",
    ],
    ["an empty schema", "example_msgs/action/Other_SendGoal_Event", ""],
  ])("returns the definitions unchanged for %s", (_description, typeName, schema) => {
    const definitions = parse(schema, { ros2: true, skipTypeFixup: true });
    expect(addRos2InterfaceTypes(typeName, definitions)).toBe(definitions);
  });

  it.each([
    ["example_msgs/srv/Other_Event", TRIGGER_SCHEMA, /example_msgs\/srv\/Other_Request/],
    [
      "example_msgs/action/Other_SendGoal_Event",
      FIBONACCI_SCHEMA,
      /example_msgs\/action\/Other_Goal/,
    ],
  ])("throws for %s without its service or action parts", (typeName, schema, missing) => {
    expect(() => addRos2InterfaceTypes(typeName, parse(schema, { ros2: true }))).toThrow(missing);
  });

  // rosbag2 names message dependencies without `/msg/`.
  it.each(["service_msgs/msg/ServiceEventInfo", "service_msgs/ServiceEventInfo"])(
    "prefers definitions from the schema over added ones: %s",
    (schemaName) => {
      const schema = [TRIGGER_SCHEMA, DELIMITER, `MSG: ${schemaName}`, "uint8 event_type"].join(
        "\n",
      );
      const definitions = addRos2InterfaceTypes(
        "std_srvs/srv/Trigger_Event",
        parse(schema, { ros2: true }),
      );
      const info = definitions.find(
        (definition) => definition.name === "service_msgs/msg/ServiceEventInfo",
      );
      expect(info?.definitions).toEqual([expect.objectContaining({ name: "event_type" })]);
    },
  );

  it("moves typeName first when the definitions contain it elsewhere", () => {
    const request = { name: "pkg/srv/X_Request", definitions: [] };
    const root = { name: "pkg/srv/X_Event", definitions: [] };
    expect(addRos2InterfaceTypes("pkg/srv/X_Event", [request, root])).toEqual([root, request]);
  });

  it("returns definitions that later calls do not share", () => {
    const typeNames = [
      "action_msgs/msg/GoalStatusArray",
      "example_msgs/action/Fibonacci_FeedbackMessage",
    ];
    const add = (typeName: string) =>
      addRos2InterfaceTypes(typeName, parse(FIBONACCI_SCHEMA, { ros2: true }));
    const expected = typeNames.map((typeName) => JSON.stringify(add(typeName)));
    for (const typeName of typeNames) {
      for (const definition of add(typeName)) {
        definition.name = "changed";
        definition.definitions.forEach((field) => (field.type = "changed"));
      }
    }
    expect(typeNames.map((typeName) => JSON.stringify(add(typeName)))).toEqual(expected);
  });

  // rosbag2 records these types with the owning action's definition when it can tell which action
  // the topic belongs to, and with their own definition otherwise.
  it.each(["action_msgs/msg/GoalStatusArray", "action_msgs/srv/CancelGoal_Event"])(
    "uses the standard definition of %s recorded with an action's definition",
    (typeName) => {
      const result = names(typeName, FIBONACCI_SCHEMA);
      expect(result[0]).toEqual(typeName);
      expect(result).not.toContain("example_msgs/action/Fibonacci_Goal");
    },
  );

  it("keeps action_msgs types recorded with their own definition", () => {
    const definitions = parse(
      [
        "GoalStatus[] status_list",
        DELIMITER,
        "MSG: action_msgs/GoalStatus",
        "int8 recorded_status",
      ].join("\n"),
      { ros2: true },
    );
    expect(addRos2InterfaceTypes("action_msgs/msg/GoalStatusArray", definitions)).toBe(definitions);
  });

  it("adds the service event root to action_msgs/srv/CancelGoal_Event recorded with its own definition", () => {
    const schema = [
      DELIMITER,
      "SRV: action_msgs/srv/CancelGoal",
      "GoalInfo goal_info",
      "---",
      "int8 return_code",
      "GoalInfo[] goals_canceling",
      DELIMITER,
      "MSG: action_msgs/GoalInfo",
      "unique_identifier_msgs/UUID goal_id",
      DELIMITER,
      "MSG: unique_identifier_msgs/UUID",
      "uint8[16] uuid",
    ].join("\n");
    const result = names("action_msgs/srv/CancelGoal_Event", schema);
    expect(result.slice(0, 2)).toEqual([
      "action_msgs/srv/CancelGoal_Event",
      "service_msgs/msg/ServiceEventInfo",
    ]);
    expect(result).toContain("action_msgs/srv/CancelGoal_Request");
  });
});
