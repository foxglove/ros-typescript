import { MessageDefinition, MessageDefinitionField } from "@foxglove/message-definition";

/**
 * Message types that rosidl generates for ROS 2 services and actions, as recorded by rosbag2:
 * service events (`<pkg>/srv/<Name>_Event`) and action topics (`<pkg>/action/<Name>_SendGoal_Event`,
 * `_GetResult_Event`, `_FeedbackMessage`, plus `action_msgs/msg/GoalStatusArray` and
 * `action_msgs/srv/CancelGoal_Event`). The schemas recorded for these topics describe the service
 * or action, not the recorded type, so these types are built here from rosidl's conventions.
 *
 * References:
 * - service events: `service_msgs/msg/ServiceEventInfo` and REP 2012
 * - action types: rosidl_actions and https://design.ros2.org/articles/actions.html
 * - recorded schemas: rosbag2_cpp `LocalMessageDefinitionSource`
 */

const SERVICE_EVENT_INFO_TYPE = "service_msgs/msg/ServiceEventInfo";
const UUID_TYPE = "unique_identifier_msgs/msg/UUID";
const GOAL_INFO_TYPE = "action_msgs/msg/GoalInfo";
const GOAL_STATUS_TYPE = "action_msgs/msg/GoalStatus";
const GOAL_STATUS_ARRAY_TYPE = "action_msgs/msg/GoalStatusArray";
const CANCEL_GOAL_SERVICE_TYPE = "action_msgs/srv/CancelGoal";
const CANCEL_GOAL_EVENT_TYPE = `${CANCEL_GOAL_SERVICE_TYPE}_Event`;

const SERVICE_EVENT_NAME = /^(?<service>[A-Za-z0-9_]+\/srv\/[A-Za-z0-9_]+)_Event$/;
const ACTION_SERVICE_EVENT_NAME =
  /^(?<action>[A-Za-z0-9_]+\/action\/[A-Za-z0-9_]+)_(?<service>SendGoal|GetResult)_Event$/;
const ACTION_FEEDBACK_MESSAGE_NAME =
  /^(?<action>[A-Za-z0-9_]+\/action\/[A-Za-z0-9_]+)_FeedbackMessage$/;
const ACTION_PART_NAME = /^[A-Za-z0-9_]+\/action\/[A-Za-z0-9_]+_(?:Goal|Result|Feedback)$/;

function field(
  name: string,
  type: string,
  { isComplex = false, isArray = false }: { isComplex?: boolean; isArray?: boolean } = {},
): MessageDefinitionField {
  return { name, type, isComplex, isArray };
}

function int8Constant(name: string, value: number): MessageDefinitionField {
  return { name, type: "int8", isConstant: true, value, valueText: String(value) };
}

const serviceEventInfoDefinition: MessageDefinition = {
  name: SERVICE_EVENT_INFO_TYPE,
  definitions: [
    { name: "REQUEST_SENT", type: "uint8", isConstant: true, value: 0, valueText: "0" },
    { name: "REQUEST_RECEIVED", type: "uint8", isConstant: true, value: 1, valueText: "1" },
    { name: "RESPONSE_SENT", type: "uint8", isConstant: true, value: 2, valueText: "2" },
    { name: "RESPONSE_RECEIVED", type: "uint8", isConstant: true, value: 3, valueText: "3" },
    field("event_type", "uint8"),
    field("stamp", "time"),
    { ...field("client_gid", "uint8", { isArray: true }), arrayLength: 16 },
    field("sequence_number", "int64"),
  ],
};

const uuidDefinition: MessageDefinition = {
  name: UUID_TYPE,
  definitions: [{ ...field("uuid", "uint8", { isArray: true }), arrayLength: 16 }],
};

const goalIdField = field("goal_id", UUID_TYPE, { isComplex: true });

const goalInfoDefinition: MessageDefinition = {
  name: GOAL_INFO_TYPE,
  definitions: [goalIdField, field("stamp", "time")],
};

/** `<service>_Event`: event metadata plus bounded (`<=1`) request and response sequences. */
function serviceEventDefinition(eventType: string, service: string): MessageDefinition {
  return {
    name: eventType,
    definitions: [
      field("info", SERVICE_EVENT_INFO_TYPE, { isComplex: true }),
      {
        ...field("request", `${service}_Request`, { isComplex: true, isArray: true }),
        arrayUpperBound: 1,
      },
      {
        ...field("response", `${service}_Response`, { isComplex: true, isArray: true }),
        arrayUpperBound: 1,
      },
    ],
  };
}

/** The types rosidl generates around an action's goal, result and feedback. */
function actionWrapperDefinitions(action: string): MessageDefinition[] {
  return [
    {
      name: `${action}_SendGoal_Request`,
      definitions: [goalIdField, field("goal", `${action}_Goal`, { isComplex: true })],
    },
    {
      name: `${action}_SendGoal_Response`,
      definitions: [field("accepted", "bool"), field("stamp", "time")],
    },
    { name: `${action}_GetResult_Request`, definitions: [goalIdField] },
    {
      name: `${action}_GetResult_Response`,
      definitions: [
        field("status", "int8"),
        field("result", `${action}_Result`, { isComplex: true }),
      ],
    },
    {
      name: `${action}_FeedbackMessage`,
      definitions: [goalIdField, field("feedback", `${action}_Feedback`, { isComplex: true })],
    },
    uuidDefinition,
  ];
}

const goalStatusArrayDefinitions: MessageDefinition[] = [
  {
    name: GOAL_STATUS_ARRAY_TYPE,
    definitions: [field("status_list", GOAL_STATUS_TYPE, { isComplex: true, isArray: true })],
  },
  {
    name: GOAL_STATUS_TYPE,
    definitions: [
      int8Constant("STATUS_UNKNOWN", 0),
      int8Constant("STATUS_ACCEPTED", 1),
      int8Constant("STATUS_EXECUTING", 2),
      int8Constant("STATUS_CANCELING", 3),
      int8Constant("STATUS_SUCCEEDED", 4),
      int8Constant("STATUS_CANCELED", 5),
      int8Constant("STATUS_ABORTED", 6),
      field("goal_info", GOAL_INFO_TYPE, { isComplex: true }),
      field("status", "int8"),
    ],
  },
  goalInfoDefinition,
  uuidDefinition,
];

const cancelGoalEventDefinitions: MessageDefinition[] = [
  serviceEventDefinition(CANCEL_GOAL_EVENT_TYPE, CANCEL_GOAL_SERVICE_TYPE),
  serviceEventInfoDefinition,
  {
    name: `${CANCEL_GOAL_SERVICE_TYPE}_Request`,
    definitions: [field("goal_info", GOAL_INFO_TYPE, { isComplex: true })],
  },
  {
    name: `${CANCEL_GOAL_SERVICE_TYPE}_Response`,
    definitions: [
      int8Constant("ERROR_NONE", 0),
      int8Constant("ERROR_REJECTED", 1),
      int8Constant("ERROR_UNKNOWN_GOAL_ID", 2),
      int8Constant("ERROR_GOAL_TERMINATED", 3),
      field("return_code", "int8"),
      field("goals_canceling", GOAL_INFO_TYPE, { isComplex: true, isArray: true }),
    ],
  },
  goalInfoDefinition,
  uuidDefinition,
];

const ACTION_INTERFACE_DEFINITIONS = new Map<string, MessageDefinition[]>([
  [GOAL_STATUS_ARRAY_TYPE, goalStatusArrayDefinitions],
  [CANCEL_GOAL_EVENT_TYPE, cancelGoalEventDefinitions],
]);

/**
 * Copy definitions built from the module-level constants above, so that callers that modify the
 * definitions they get back (e.g. `fixupTypes`) cannot change what later calls return.
 */
function copyDefinition({ name, definitions }: MessageDefinition): MessageDefinition {
  return { name, definitions: definitions.map((definition) => ({ ...definition })) };
}

/** `pkg/msg/Type` as rosbag2 names message dependencies in a schema: `pkg/Type`. */
function withoutMsgNamespace(name: string): string {
  return name.replace(/^([^/]+)\/msg\//, "$1/");
}

/**
 * The definitions to add for `typeName`, root first, and the parsed types they build on.
 *
 * @returns undefined if `typeName` is not a service or action type generated by rosidl
 */
function definitionsForType(
  typeName: string,
): { added: MessageDefinition[]; requires: string[] } | undefined {
  const serviceEvent = SERVICE_EVENT_NAME.exec(typeName)?.groups;
  if (serviceEvent != undefined) {
    const { service } = serviceEvent as { service: string };
    return {
      added: [serviceEventDefinition(typeName, service), serviceEventInfoDefinition],
      requires: [`${service}_Request`, `${service}_Response`],
    };
  }
  const actionServiceEvent = ACTION_SERVICE_EVENT_NAME.exec(typeName)?.groups;
  if (actionServiceEvent != undefined) {
    const { action, service } = actionServiceEvent as { action: string; service: string };
    return {
      added: [
        serviceEventDefinition(typeName, `${action}_${service}`),
        serviceEventInfoDefinition,
        ...actionWrapperDefinitions(action),
      ],
      requires: [service === "SendGoal" ? `${action}_Goal` : `${action}_Result`],
    };
  }
  const feedbackMessage = ACTION_FEEDBACK_MESSAGE_NAME.exec(typeName)?.groups;
  if (feedbackMessage != undefined) {
    const { action } = feedbackMessage as { action: string };
    const wrappers = actionWrapperDefinitions(action);
    const root = wrappers.find((definition) => definition.name === typeName)!;
    return {
      added: [root, ...wrappers.filter((definition) => definition !== root)],
      requires: [`${action}_Feedback`],
    };
  }
  return undefined;
}

/**
 * Add the message types that rosidl generates for ROS 2 service and action topics to the
 * definitions parsed from a recorded schema.
 *
 * rosbag2 records service events (`<pkg>/srv/<Name>_Event`) and action topics with a schema that
 * describes the service or action: a `SRV:` or `ACTION:` section, parsed by
 * `parse(text, { ros2: true })`. The recorded type itself, such as the service event or
 * `<pkg>/action/<Name>_FeedbackMessage`, is defined by rosidl convention rather than by the schema,
 * so it is added here.
 *
 * `action_msgs/msg/GoalStatusArray` and `action_msgs/srv/CancelGoal_Event` are recorded either
 * with their own definition or with the definition of the action they belong to. In the latter
 * case their standard definitions are returned. In the former, they are handled like any other
 * message or service event.
 *
 * @param typeName The recorded type, e.g. a channel's schema name
 * @param definitions Definitions parsed from the recorded schema
 * A message type that both the schema and the added definitions describe keeps the schema's
 * definition, including when the schema names it `pkg/Type` instead of `pkg/msg/Type`.
 *
 * @returns The definitions with the root type `typeName` first, as message readers expect. Returns
 * `definitions` unchanged when `typeName` is not a service or action type, when they start with
 * `typeName` or with an unnamed root definition of their own. When they contain `typeName` elsewhere,
 * it is moved first.
 * @throws If `typeName` is a service or action type, and the definitions have no root definition
 * and lack the service or action parts it is built from
 */
export function addRos2InterfaceTypes(
  typeName: string,
  definitions: MessageDefinition[],
): MessageDefinition[] {
  const names = new Set(definitions.map((definition) => definition.name));
  if (names.has(typeName)) {
    const first = definitions[0];
    if (first?.name == undefined || first.name === typeName) {
      return definitions;
    }
    return [
      ...definitions.filter((definition) => definition.name === typeName),
      ...definitions.filter((definition) => definition.name !== typeName),
    ];
  }

  const actionInterfaceDefinitions = ACTION_INTERFACE_DEFINITIONS.get(typeName);
  if (
    actionInterfaceDefinitions != undefined &&
    definitions.some(
      (definition) => definition.name != undefined && ACTION_PART_NAME.test(definition.name),
    )
  ) {
    return actionInterfaceDefinitions.map(copyDefinition);
  }

  const forType = definitionsForType(typeName);
  if (forType == undefined) {
    return definitions;
  }
  const missing = forType.requires.filter((name) => !names.has(name));
  if (missing.length > 0) {
    // An unnamed first definition is the recorded type's own definition.
    if (definitions[0] != undefined && definitions[0].name == undefined) {
      return definitions;
    }
    throw new Error(`Missing definition of ${missing.join(", ")} for ${typeName}`);
  }
  // Definitions from the schema take precedence over the added ones, except for the root. An added
  // `pkg/msg/Type` that the schema names `pkg/Type` keeps its name, as the added definitions refer
  // to it by that name, with the schema's fields.
  const schemaDefinitionsByName = new Map(
    definitions.map((definition) => [definition.name, definition]),
  );
  const [root, ...dependencies] = forType.added;
  const added: MessageDefinition[] = [copyDefinition(root!)];
  for (const dependency of dependencies) {
    if (names.has(dependency.name)) {
      continue;
    }
    const schemaDefinition = schemaDefinitionsByName.get(withoutMsgNamespace(dependency.name!));
    added.push(
      schemaDefinition != undefined
        ? { name: dependency.name, definitions: schemaDefinition.definitions }
        : copyDefinition(dependency),
    );
  }
  return [...added, ...definitions];
}
