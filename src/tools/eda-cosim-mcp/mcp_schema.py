"""Shared JSON schema primitives used by the desktop tool contracts."""
import math
import sys


class ToolError(Exception):
    """A message safe to return to the caller."""


def require(ok, message="工具参数无效"):
    if not ok:
        raise ToolError(message)


def obj(properties, required=None):
    return {"type": "object", "properties": properties, "additionalProperties": False,
            "required": list(properties) if required is None else required}


TEXT = {"type": "string", "minLength": 1}
BOOL = {"type": "boolean"}


class Choice(dict):
    """A JSON Schema oneOf discriminated by a string field."""
    def __init__(self, field, branches, check_extra):
        super().__init__(type="object", oneOf=branches)
        self.field = field
        self.check_extra = check_extra

    def check(self, value):
        require(isinstance(value, dict), "需要对象参数")
        choice = value.get(self.field)
        branch = next((s for s in self["oneOf"] if choice in s["properties"][self.field]["enum"]), None)
        require(branch, "未知操作 " + self.field)
        validate(value, branch)
        self.check_extra(value)


def validate(value, schema):
    if isinstance(schema, Choice):
        return schema.check(value)
    kind = schema["type"]
    if kind == "object":
        require(isinstance(value, dict))
        require(len(value) >= schema.get("minProperties", 0), "请指定要更新的参数")
        require(set(schema.get("required", [])) <= value.keys(), "缺少必填参数")
        for key, item in value.items():
            require(isinstance(key, str) and key and key not in ("__proto__", "prototype", "constructor"))
            child = schema.get("properties", {}).get(key, schema["additionalProperties"])
            require(child, "存在未定义的参数")
            validate(item, child)
        if "oneOf" in schema:
            require(sum(set(option["required"]) <= value.keys() for option in schema["oneOf"]) == 1,
                    "请指定 path 或 example，仅限一项")
    elif kind == "array":
        require(isinstance(value, list))
        if "minItems" in schema:
            require(len(value) >= schema["minItems"])
        if "maxItems" in schema:
            require(len(value) <= schema["maxItems"])
        for item in value:
            validate(item, schema["items"])
        if schema.get("uniqueItems"):
            require(len(set(value)) == len(value), "不能有重复选项")
    elif kind == "string":
        require(isinstance(value, str) and len(value.strip()) >= schema.get("minLength", 0)
                and "\0" not in value and ("enum" not in schema or value in schema["enum"]))
    elif kind == "boolean":
        require(type(value) is bool)
    elif kind == "integer":
        require(type(value) is int and value >= schema["minimum"] and ("maximum" not in schema or value <= schema["maximum"]))
    elif kind == "number":
        require(type(value) in (float, int) and -sys.float_info.max <= value <= sys.float_info.max and math.isfinite(value))
        require(("minimum" not in schema or value >= schema["minimum"])
                and ("maximum" not in schema or value <= schema["maximum"])
                and ("exclusiveMinimum" not in schema or value > schema["exclusiveMinimum"]), "数值超出工具允许范围")
    else:
        raise ToolError("不支持的参数类型")
