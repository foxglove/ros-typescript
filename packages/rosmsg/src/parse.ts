// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import {
  MessageDefinition,
  MessageDefinitionField,
  isMsgDefEqual,
} from "@foxglove/message-definition";
import { Grammar, Parser } from "nearley";

import { buildRos2Type } from "./buildRos2Type";
import ros1Rules from "./ros1.ne";

const ROS1_GRAMMAR = Grammar.fromCompiled(ros1Rules);

/**
 * Header of a ROS 2 `.srv` or `.action` section, as written by rosbag2 for service and action
 * topics, e.g. `SRV: std_srvs/srv/Trigger`.
 */
const ROS2_INTERFACE_HEADER = /^(?<kind>SRV|ACTION): (?<name>[^\s#]+)\s*(?:#.*)?$/;
const INTERFACE_PART_SEPARATOR = /^---\s*(?:#.*)?$/;

/** Name suffixes of the message types generated from each part of an interface definition. */
const INTERFACE_PART_SUFFIXES: Record<string, readonly string[]> = {
  SRV: ["Request", "Response"],
  ACTION: ["Goal", "Result", "Feedback"],
};

export type ParseOptions = {
  /** Parse message definitions as ROS 2. Otherwise, parse as ROS1 */
  ros2?: boolean;
  /**
   * Return the original type names used in the file, without normalizing to
   * fully qualified type names
   */
  skipTypeFixup?: boolean;
};

// Given a raw message definition string, parse it into an object representation.
// Example return value:
// [{
//   name: undefined,
//   definitions: [
//     {
//       arrayLength: undefined,
//       isArray: false,
//       isComplex: false,
//       name: "name",
//       type: "string",
//       defaultValue: undefined
//     }, ...
//   ],
// }, ... ]
//
// See unit tests for more examples.
export function parse(messageDefinition: string, options: ParseOptions = {}): MessageDefinition[] {
  // read all the lines and remove empties
  const allLines = messageDefinition
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line);

  const sections: { line: string }[][] = [[]];
  // group lines into individual definitions
  allLines.forEach((line) => {
    // ignore comment lines
    if (line.startsWith("#")) {
      return;
    }

    // definitions are split by equal signs
    if (line.startsWith("==")) {
      sections.push([]);
    } else {
      sections[sections.length - 1]!.push({ line });
    }
  });

  const types: MessageDefinition[] = [];
  let hasInterfaceSection = false;
  for (const definitionLines of sections) {
    if (options.ros2 !== true) {
      types.push(buildType(definitionLines, ROS1_GRAMMAR));
      continue;
    }
    const interfaceTypes = buildRos2InterfaceTypes(definitionLines);
    if (interfaceTypes) {
      hasInterfaceSection = true;
      types.push(...interfaceTypes);
    } else {
      types.push(buildRos2Type(definitionLines));
    }
  }

  // rosbag2 writes service and action definitions after an empty root section: the root type
  // (e.g. a service event) is not described by the text. Drop it, so that it is not mistaken for a
  // duplicate of an empty request or result below.
  const root = types[0];
  if (hasInterfaceSection && root?.name == undefined && root?.definitions.length === 0) {
    types.shift();
  }

  // Filter out duplicate types to handle the case where schemas are erroneously duplicated
  // e.g. caused by a bug in `mcap convert`. Removing duplicates here will avoid that searching
  // a type by name will return more than one result.
  const seenTypes: MessageDefinition[] = [];
  // eslint-disable-next-line @typescript-eslint/strict-boolean-expressions
  const uniqueTypes = types.filter((definition) => {
    return seenTypes.find((otherDefinition) => isMsgDefEqual(definition, otherDefinition))
      ? false
      : seenTypes.push(definition); // Always evaluates to true;
  });

  // Fix up complex type names
  if (options.skipTypeFixup !== true) {
    fixupTypes(uniqueTypes);
  }

  return uniqueTypes;
}

/**
 * Normalize type names of complex types to fully qualified type names.
 * Example: `Marker` (defined in `visualization_msgs/MarkerArray` message) becomes `visualization_msgs/Marker`.
 */
export function fixupTypes(types: MessageDefinition[]): void {
  types.forEach(({ definitions, name }) => {
    definitions.forEach((definition) => {
      if (definition.isComplex === true) {
        // The type might be under a namespace (e.g. std_msgs or std_msgs/msg) which is required
        // to uniquely retrieve the type by its name.
        const typeNamespace = name?.split("/").slice(0, -1).join("/");
        const foundName = findTypeByName(types, definition.type, typeNamespace).name;
        if (foundName == undefined) {
          throw new Error(`Missing type definition for ${definition.type}`);
        }
        definition.type = foundName;
      }
    });
  });
}

/**
 * Build the message types generated from a ROS 2 `.srv` or `.action` section: `<name>_Request`
 * and `<name>_Response` for a service, `<name>_Goal`, `<name>_Result` and `<name>_Feedback` for an
 * action.
 *
 * @returns undefined if the section is not a service or action definition
 */
function buildRos2InterfaceTypes(lines: { line: string }[]): MessageDefinition[] | undefined {
  const header = lines[0] != undefined ? ROS2_INTERFACE_HEADER.exec(lines[0].line) : undefined;
  if (header?.groups == undefined) {
    return undefined;
  }
  const { kind, name } = header.groups as { kind: string; name: string };
  const suffixes = INTERFACE_PART_SUFFIXES[kind]!;
  const parts: { line: string }[][] = [[]];
  for (const line of lines.slice(1)) {
    if (INTERFACE_PART_SEPARATOR.test(line.line)) {
      parts.push([]);
    } else {
      parts[parts.length - 1]!.push(line);
    }
  }
  if (parts.length !== suffixes.length) {
    throw new Error(
      `Expected ${suffixes.length - 1} '---' separator(s) in ${kind} definition of ${name}, found ${parts.length - 1}`,
    );
  }
  return parts.map((partLines, index) => ({
    name: `${name}_${suffixes[index]!}`,
    definitions: buildRos2Type(partLines).definitions,
  }));
}

function buildType(lines: { line: string }[], grammar: Grammar): MessageDefinition {
  const definitions: MessageDefinitionField[] = [];
  let complexTypeName: string | undefined;
  lines.forEach(({ line }) => {
    if (line.startsWith("MSG:")) {
      const [_, name] = simpleTokenization(line);
      complexTypeName = name?.trim();
      return;
    }

    const parser = new Parser(grammar);
    parser.feed(line);
    const results = parser.finish() as MessageDefinitionField[];
    if (results.length === 0) {
      throw new Error(`Could not parse line: '${line}'`);
    } else if (results.length > 1) {
      throw new Error(`Ambiguous line: '${line}'`);
    }
    const result = results[0];
    if (result != undefined) {
      result.type = normalizeType(result.type);
      definitions.push(result);
    }
  });
  return { name: complexTypeName, definitions };
}

function simpleTokenization(line: string): string[] {
  return line
    .replace(/#.*/gi, "")
    .split(" ")
    .filter((word) => word);
}

/**
 * Namespaces to search, in order, for an unqualified type name used in a type in `typeNamespace`.
 * A service or action part (e.g. `pkg/srv/Name_Request`) refers to message types of its package,
 * which concatenated definitions name `pkg/Type` or `pkg/msg/Type`.
 */
function namespacesToSearch(typeNamespace: string): string[] {
  const interfacePackage = /^(?<pkg>.+)\/(?:srv|action)$/.exec(typeNamespace)?.groups?.pkg;
  return interfacePackage != undefined
    ? [typeNamespace, interfacePackage, `${interfacePackage}/msg`]
    : [typeNamespace];
}

function findTypeByName(
  types: MessageDefinition[],
  name: string,
  typeNamespace?: string,
): MessageDefinition {
  let matches: MessageDefinition[] = [];
  if (name.length !== 0 && !name.includes("/") && name !== "Header" && typeNamespace) {
    // Type namespace is given, create fully-qualified name and match exact
    for (const namespace of namespacesToSearch(typeNamespace)) {
      matches = types.filter((type) => type.name === `${namespace}/${name}`);
      if (matches.length > 0) {
        break;
      }
    }
  } else {
    matches = types.filter((type) => {
      const typeName = type.name ?? "";
      // if the search is empty, return unnamed types
      if (name.length === 0) {
        return typeName.length === 0;
      }

      if (name.includes("/")) {
        // Fully-qualified name, match exact
        return typeName === name;
      } else if (name === "Header") {
        // Header is a special case, see http://wiki.ros.org/msg#Fields
        return typeName === `std_msgs/Header`;
      } else {
        // Fallback, return if the search is in the type name
        return typeName.endsWith(`/${name}`);
      }
    });
  }
  if (matches[0] == undefined) {
    throw new Error(
      `Expected 1 top level type definition for '${name}' but found ${matches.length}`,
    );
  }

  if (matches.length > 1) {
    throw new Error(`Cannot unambiguously determine fully-qualified type name for '${name}'`);
  }
  return matches[0];
}

export function normalizeType(type: string): string {
  // Normalize deprecated aliases
  if (type === "char") {
    return "uint8";
  } else if (type === "byte") {
    return "int8";
  }
  return type;
}
