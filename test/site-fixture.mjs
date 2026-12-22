import { newSiteConfig } from "../shared/sites.js";

export const fixture = newSiteConfig({
  "guide": "测试配置查询 show=all",
  "auth": {
    "kind": "token",
    "source": {
      "type": "storage",
      "area": "auto",
      "key": "token|user",
      "match": "pattern",
      "valueType": "json",
      "field": "accessToken"
    },
    "target": {
      "type": "query",
      "name": "accessToken",
      "prefix": ""
    }
  },
  "tools": [
    {
      "name": "nacos_read_config",
      "description": "读取已授权 Nacos 站点配置，按原始文本返回，包含配置中的敏感值。namespace 为空表示 public。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "dataId": {
            "type": "string",
            "description": "配置标识",
            "maxLength": 255,
            "minLength": 1
          },
          "group": {
            "type": "string",
            "description": "分组",
            "maxLength": 255,
            "default": "DEFAULT_GROUP",
            "minLength": 1
          },
          "namespace": {
            "type": "string",
            "description": "命名空间 ID，public 使用空字符串",
            "maxLength": 255,
            "default": ""
          }
        },
        "required": [
          "dataId"
        ],
        "additionalProperties": false
      },
      "request": {
        "method": "GET",
        "path": "/v1/cs/configs",
        "query": {
          "dataId": {
            "parameter": "dataId"
          },
          "group": {
            "parameter": "group"
          },
          "tenant": {
            "parameter": "namespace"
          },
          "show": {
            "value": "all"
          }
        }
      },
      "response": {
        "fields": {
          "dataId": "dataId",
          "group": "group",
          "content": "content"
        },
        "equals": [
          {
            "path": "dataId",
            "parameter": "dataId"
          },
          {
            "path": "group",
            "parameter": "group"
          }
        ]
      }
    },
    {
      "name": "nacos_list_configs",
      "description": "分页查询已授权 Nacos 的配置目录。dataId 和 group 支持 * 模糊匹配，空值不限，namespace 为空表示 public。返回当前页摘要及总数。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "dataId": {
            "type": "string",
            "description": "配置名称筛选",
            "maxLength": 255,
            "default": ""
          },
          "group": {
            "type": "string",
            "description": "分组筛选",
            "maxLength": 255,
            "default": ""
          },
          "namespace": {
            "type": "string",
            "description": "命名空间 ID",
            "maxLength": 255,
            "default": ""
          },
          "pageNo": {
            "type": "integer",
            "minimum": 1,
            "default": 1
          },
          "pageSize": {
            "type": "integer",
            "minimum": 1,
            "maximum": 100,
            "default": 10
          }
        },
        "required": [],
        "additionalProperties": false
      },
      "request": {
        "method": "GET",
        "path": "/v1/cs/configs",
        "query": {
          "search": {
            "value": "blur"
          },
          "dataId": {
            "parameter": "dataId"
          },
          "group": {
            "parameter": "group"
          },
          "tenant": {
            "parameter": "namespace"
          },
          "pageNo": {
            "parameter": "pageNo"
          },
          "pageSize": {
            "parameter": "pageSize"
          }
        }
      },
      "response": {
        "fields": {
          "totalCount": "totalCount",
          "pageNumber": "pageNumber",
          "pagesAvailable": "pagesAvailable",
          "pageItems": "pageItems"
        }
      }
    }
  ]
});
