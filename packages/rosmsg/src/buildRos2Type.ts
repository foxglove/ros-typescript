import { MessageDefinition, MessageDefinitionField } from "@foxglove/message-definition";

/**
 * Parser for ROS 2 type definition lines.
 * Reference implementation: https://github.com/ros2/rosidl/blob/master/rosidl_adapter/rosidl_adapter/parser.py
 */

const TYPE = String.raw`(?<type>[a-zA-Z0-9_/]+)`;
// Limit grouped dimensions to ASCII decimal digits.
const DECIMAL_DIMENSION = String.raw`(?:\d+|\+?\d+(?:_\d+)+)`;
const STRING_BOUND = String.raw`(?:<=(?<stringBound>${DECIMAL_DIMENSION}))`;
const ARRAY_BOUND = String.raw`(?:(?<unboundedArray>\[\])|\[(?<arrayLength>${DECIMAL_DIMENSION})\]|\[<=(?<arrayBound>${DECIMAL_DIMENSION})\])`;
const NAME = String.raw`(?<name>[a-zA-Z0-9_]+)`;
const QUOTED_STRING = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"`;
const COMMENT_TERMINATED_LITERAL = String.raw`(?:${QUOTED_STRING}|(?:\\.|[^\s'"#\\])(?:\\.|[^#\\])*)`;
const ARRAY_TERMINATED_LITERAL = String.raw`(?:${QUOTED_STRING}|(?:\\.|[^\s'"\],#\\])(?:\\.|[^\],#\\])*)`;
const CONSTANT_ASSIGNMENT = String.raw`\s*=\s*(?<constantValue>${COMMENT_TERMINATED_LITERAL}?)`;
const DEFAULT_VALUE_ARRAY = String.raw`\[(?:${ARRAY_TERMINATED_LITERAL},)*${ARRAY_TERMINATED_LITERAL}?\]`;
const DEFAULT_VALUE = String.raw`(?<defaultValue>${DEFAULT_VALUE_ARRAY}|${COMMENT_TERMINATED_LITERAL})`;
const COMMENT = String.raw`(?:#.*)`;
const DEFINITION_LINE_REGEX = new RegExp(
  String.raw`^${TYPE}${STRING_BOUND}?${ARRAY_BOUND}?\s+${NAME}(?:${CONSTANT_ASSIGNMENT}|\s+${DEFAULT_VALUE})?\s*${COMMENT}?$`,
);

const STRING_ESCAPES = String.raw`\\(?<char>['"abfnrtv\\])|\\(?<oct>[0-7]{1,3})|\\x(?<hex2>[a-fA-F0-9]{2})|\\u(?<hex4>[a-fA-F0-9]{4})|\\U(?<hex8>[a-fA-F0-9]{8})`;

const BUILTIN_TYPES = [
  "bool",
  "byte",
  "char",
  "float32",
  "float64",
  "int8",
  "uint8",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
  "string",
  "wstring",
  "time",
  "duration",
  "builtin_interfaces/Time",
  "builtin_interfaces/Duration",
  "builtin_interfaces/msg/Time",
  "builtin_interfaces/msg/Duration",
];

type NumericSyntax = "legacy" | "ros2";

function parseBigIntLiteral(str: string, min: bigint, max: bigint, numericSyntax: NumericSyntax) {
  let value: bigint;
  if (numericSyntax === "ros2") {
    const { negative, magnitude } = parseRos2IntegerParts(str);
    value = BigInt(magnitude);
    if (negative) {
      value = -value;
    }
  } else {
    value = BigInt(str);
  }
  if (value < min || value > max) {
    throw new Error(`Number ${str} out of range [${min}, ${max}]`);
  }
  return value;
}

const ROS2_INTEGER_LITERAL =
  /^([+-]?)(\d+(?:_\d+)*|0[xX]_?[\da-fA-F]+(?:_[\da-fA-F]+)*|0[oO]_?[0-7]+(?:_[0-7]+)*|0[bB]_?[01]+(?:_[01]+)*)$/;

function parseRos2IntegerParts(str: string): { negative: boolean; magnitude: string } {
  const match = ROS2_INTEGER_LITERAL.exec(str);
  if (match == undefined) {
    throw new Error(`Invalid numeric literal: ${str}`);
  }
  const [, sign, magnitude] = match;
  return { negative: sign === "-", magnitude: magnitude!.replace(/_/g, "") };
}

function parseRos2Integer(str: string): number {
  const { negative, magnitude } = parseRos2IntegerParts(str);
  const value = Number(magnitude);
  return negative ? -value : value;
}

const FLOAT_DIGITS = String.raw`\d+(?:_\d+)*`;
const ROS2_FLOAT_LITERAL = new RegExp(
  String.raw`^(?<sign>[+-]?)(?:(?<infinity>inf(?:inity)?)|nan|(?:${FLOAT_DIGITS}(?:\.(?:${FLOAT_DIGITS})?)?|\.${FLOAT_DIGITS})(?:e[+-]?${FLOAT_DIGITS})?)$`,
  "i",
);

function parseRos2Float(str: string): number {
  const match = ROS2_FLOAT_LITERAL.exec(str);
  if (match == undefined) {
    throw new Error(`Invalid floating-point literal: ${str}`);
  }
  const { sign, infinity } = match.groups!;
  if (infinity != undefined) {
    return sign === "-" ? -Infinity : Infinity;
  }
  return Number(str.replace(/_/g, ""));
}

function parseNumberLiteral(
  str: string,
  min: number,
  max: number,
  readInteger: (str: string) => number,
): number {
  const value = readInteger(str);
  if (Number.isNaN(value)) {
    throw new Error(`Invalid numeric literal: ${str}`);
  }
  if (value < min || value > max) {
    throw new Error(`Number ${str} out of range [${min}, ${max}]`);
  }
  return value;
}

function parseDimension(str: string | undefined, max: number | undefined): number | undefined {
  if (str == undefined) {
    return undefined;
  }
  // Keep the existing behavior on declarations without grouped dimensions.
  if (max == undefined) {
    return parseInt(str);
  }
  const value = Number(str.replace(/_/g, ""));
  if (value === 0 || value > max) {
    throw new Error(`Dimension ${str} out of range [1, ${max}]`);
  }
  return value;
}

const LITERAL_REGEX = new RegExp(ARRAY_TERMINATED_LITERAL, "y");
const COMMA_OR_END_REGEX = /\s*(,)\s*|\s*$/y;
function parseArrayLiteral(
  type: string,
  rawStr: string,
  options: { numericSyntax: NumericSyntax; stringBound: number | undefined },
): boolean[] | bigint[] | number[] | string[] {
  if (!rawStr.startsWith("[") || !rawStr.endsWith("]")) {
    throw new Error("Array must start with [ and end with ]");
  }
  const str = rawStr.substring(1, rawStr.length - 1);
  if (type === "string" || type === "wstring") {
    const results: string[] = [];
    let offset = 0;
    while (offset < str.length) {
      if (str[offset] === ",") {
        throw new Error("Expected array element before comma");
      }
      LITERAL_REGEX.lastIndex = offset;
      let match = LITERAL_REGEX.exec(str);
      if (match) {
        results.push(parseStringLiteral(match[0], options.stringBound, "array"));
        offset = LITERAL_REGEX.lastIndex;
      }

      COMMA_OR_END_REGEX.lastIndex = offset;
      match = COMMA_OR_END_REGEX.exec(str);
      if (!match) {
        throw new Error("Expected comma or end of array");
      }
      if (!match[1]) {
        break;
      }
      offset = COMMA_OR_END_REGEX.lastIndex;
    }
    return results;
  }
  return str
    .split(",")
    .map((part) => parsePrimitiveLiteral(type, part.trim(), options.numericSyntax)) as
    | boolean[]
    | bigint[]
    | number[]
    | string[];
}

function parseStringLiteral(
  maybeQuotedStr: string,
  bound?: number,
  position: "scalar" | "array" = "scalar",
): string {
  let quoteThatMustBeEscaped = "";
  let str = maybeQuotedStr;
  for (const quote of ["'", '"']) {
    if (maybeQuotedStr.startsWith(quote)) {
      if (!maybeQuotedStr.endsWith(quote)) {
        throw new Error(`Expected terminating ${quote} in string literal: ${maybeQuotedStr}`);
      }
      quoteThatMustBeEscaped = quote;
      str = maybeQuotedStr.substring(quote.length, maybeQuotedStr.length - quote.length);
      break;
    }
  }
  if (bound != undefined) {
    // ROS 2 counts characters before interpreting escapes other than the surrounding quote.
    const value = quoteThatMustBeEscaped
      ? str.split(`\\${quoteThatMustBeEscaped}`).join(quoteThatMustBeEscaped)
      : str;
    if (Array.from(position === "array" ? value.trim() : value).length > bound) {
      throw new Error(`String default exceeds bound ${bound}`);
    }
  }
  if (
    // eslint-disable-next-line no-constant-binary-expression, @typescript-eslint/no-unnecessary-condition
    !new RegExp(String.raw`^(?:[^\\${quoteThatMustBeEscaped}]|${STRING_ESCAPES})*$`).test(str) ==
    undefined
  ) {
    throw new Error(`Invalid string literal: ${str}`);
  }
  return str.replace(new RegExp(STRING_ESCAPES, "g"), (...args) => {
    const { char, oct, hex2, hex4, hex8 } = args[args.length - 1] as NonNullable<
      RegExpMatchArray["groups"]
    >;
    const hex = hex2 ?? hex4 ?? hex8;
    if (char != undefined) {
      return {
        "'": "'",
        '"': '"',
        a: "\x07",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
        v: "\v",
        "\\": "\\",
      }[char]!;
    } else if (oct != undefined) {
      return String.fromCodePoint(parseInt(oct, 8));
    } else if (hex != undefined) {
      return String.fromCodePoint(parseInt(hex, 16));
    } else {
      throw new Error("Expected exactly one matched group");
    }
  });
}

function parsePrimitiveLiteral(
  type: string,
  str: string,
  numericSyntax: NumericSyntax = "legacy",
): boolean | number | bigint | string {
  const readInteger = numericSyntax === "ros2" ? parseRos2Integer : parseInt;
  switch (type) {
    case "bool":
      if (["true", "True", "1"].includes(str)) {
        return true;
      } else if (["false", "False", "0"].includes(str)) {
        return false;
      }
      break;
    case "float32":
    case "float64": {
      if (numericSyntax === "ros2") {
        return parseRos2Float(str);
      }
      const value = parseFloat(str);
      if (!Number.isNaN(value)) {
        return value;
      }
      break;
    }
    case "int8":
      return parseNumberLiteral(str, ~0x7f, 0x7f, readInteger);
    case "uint8":
      return parseNumberLiteral(str, 0, 0xff, readInteger);
    case "int16":
      return parseNumberLiteral(str, ~0x7fff, 0x7fff, readInteger);
    case "uint16":
      return parseNumberLiteral(str, 0, 0xffff, readInteger);
    case "int32":
      return parseNumberLiteral(str, ~0x7fffffff, 0x7fffffff, readInteger);
    case "uint32":
      return parseNumberLiteral(str, 0, 0xffffffff, readInteger);
    case "int64":
      return parseBigIntLiteral(str, ~0x7fffffffffffffffn, 0x7fffffffffffffffn, numericSyntax);
    case "uint64":
      return parseBigIntLiteral(str, 0n, 0xffffffffffffffffn, numericSyntax);
    case "string":
    case "wstring":
      return parseStringLiteral(str);
  }
  throw new Error(`Invalid literal of type ${type}: ${str}`);
}

function normalizeType(type: string): string {
  switch (type) {
    case "char":
      return "uint8";
    case "byte":
      return "uint8";
    case "builtin_interfaces/Time":
    case "builtin_interfaces/msg/Time":
      return "time";
    case "builtin_interfaces/Duration":
    case "builtin_interfaces/msg/Duration":
      return "duration";
  }
  return type;
}
export function buildRos2Type(lines: { line: string }[]): MessageDefinition {
  const definitions: MessageDefinitionField[] = [];
  let complexTypeName: string | undefined;
  for (const { line } of lines) {
    let match;
    if (line.startsWith("#")) {
      continue;
    } else if ((match = /^MSG: ([^ ]+)\s*(?:#.+)?$/.exec(line))) {
      complexTypeName = match[1];
      continue;
    } else if ((match = DEFINITION_LINE_REGEX.exec(line))) {
      const {
        type: rawType,
        stringBound,
        unboundedArray,
        arrayLength,
        arrayBound,
        name,
        constantValue,
        defaultValue,
      } = match.groups!;
      const type = normalizeType(rawType!);
      const hasGroupedDimension = [arrayLength, arrayBound, stringBound].some(
        (dimension) => dimension?.includes("_") === true,
      );

      if (stringBound != undefined && type !== "string" && type !== "wstring") {
        throw new Error(`Invalid string bound for type ${type}`);
      }
      if (constantValue != undefined) {
        if (hasGroupedDimension) {
          throw new Error(`Invalid constant type in line: '${line}'`);
        }
        if (!/^[A-Z](?:_?[A-Z0-9]+)*$/.test(name!)) {
          throw new Error(`Invalid constant name: ${name!}`);
        }
      } else {
        if (!/^[a-z](?:_?[a-z0-9]+)*$/.test(name!)) {
          throw new Error(`Invalid field name: ${name!}`);
        }
      }
      const isComplex = !BUILTIN_TYPES.includes(type);
      const isArray =
        unboundedArray != undefined || arrayLength != undefined || arrayBound != undefined;
      const maxBound = hasGroupedDimension ? Number.MAX_SAFE_INTEGER : undefined;
      const fixedLength = parseDimension(arrayLength, hasGroupedDimension ? 0xffffffff : undefined);
      const arrayUpperBound = parseDimension(arrayBound, maxBound);
      const upperBound = parseDimension(stringBound, maxBound);
      const defaultLiteral = defaultValue?.trim();
      const arrayDefault =
        isArray && defaultLiteral != undefined
          ? hasGroupedDimension &&
            !isComplex &&
            type !== "time" &&
            type !== "duration" &&
            defaultLiteral === "[]"
            ? []
            : parseArrayLiteral(type, defaultLiteral, {
                numericSyntax: hasGroupedDimension ? "ros2" : "legacy",
                stringBound: hasGroupedDimension ? upperBound : undefined,
              })
          : undefined;
      // Apply ROS 2's default-size checks to newly supported grouped dimensions.
      if (
        arrayDefault != undefined &&
        hasGroupedDimension &&
        ((fixedLength != undefined && arrayDefault.length !== fixedLength) ||
          (arrayUpperBound != undefined && arrayDefault.length > arrayUpperBound))
      ) {
        throw new Error(`Array default does not fit dimensions in line: '${line}'`);
      }
      const fieldDefault =
        arrayDefault ??
        (defaultLiteral == undefined
          ? undefined
          : hasGroupedDimension && upperBound != undefined
            ? parseStringLiteral(defaultLiteral, upperBound)
            : parsePrimitiveLiteral(type, defaultLiteral));
      definitions.push({
        name: name!,
        type,
        isComplex: constantValue != undefined ? isComplex || undefined : isComplex,
        isConstant: constantValue != undefined || undefined,
        isArray: constantValue != undefined ? isArray || undefined : isArray,
        arrayLength: fixedLength,
        arrayUpperBound,
        upperBound,
        defaultValue: fieldDefault,
        value:
          constantValue != undefined
            ? parsePrimitiveLiteral(type, constantValue.trim())
            : undefined,
        valueText: constantValue?.trim(),
      });
    } else {
      throw new Error(`Could not parse line: '${line}'`);
    }
  }
  return { name: complexTypeName, definitions };
}
