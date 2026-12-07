/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

export type HostPlatform = 'macos' | 'windows' | 'linux';
export type MenuScope = 'all' | 'files' | 'folders';
export type MenuActionKind = 'new_file' | 'open_with' | 'copy_path' | 'custom_command';

export const OWNER_ID = 'org.apache.maka.context-menu';
export const OWNER_METADATA_FILENAME = 'org.apache.maka.context-menu.json';
export const WINDOWS_KEY_PREFIX = 'MakaCtx_';
export const WINDOWS_SCRIPT_OWNER_HEADER =
  '# maka-context-menu-owner: org.apache.maka.context-menu';
export const WINDOWS_OWNER_VALUE_NAME = 'MakaContextMenuOwner';
export const STAGE_PREFIX = '.maka-ctx-stage-';
export const BACKUP_PREFIX = '.maka-ctx-bak-';

export const MAX_CONTEXT_MENU_ITEMS = 64;
export const MAX_ID_LEN = 64;
export const MAX_NAME_LEN = 80;
export const MAX_FILENAME_BYTES = 200;
export const MAX_TEMPLATE_BYTES = 64 * 1024;
export const MAX_COMMAND_BYTES = 8 * 1024;
export const MAX_APP_PATH_LEN = 1024;

export interface ContextMenuItemInput {
  id: string;
  name: string;
  enabled: boolean;
  scope: MenuScope;
  actionKind: MenuActionKind;
  extension?: string | null;
  defaultName?: string | null;
  template?: string | null;
  appPath?: string | null;
  command?: string | null;
}

export interface ManagedContextMenuEntry {
  id: string;
  name: string;
  order: number;
  path: string;
  scope?: MenuScope | null;
  actionKind?: MenuActionKind | null;
}

export interface ExternalContextMenuEntry {
  name: string;
  path: string;
}

export interface ContextMenuListOutput {
  supported: boolean;
  platform: HostPlatform;
  servicesDir: string;
  managed: ManagedContextMenuEntry[];
  external: ExternalContextMenuEntry[];
  installedApps: string[];
}

export interface ContextMenuSyncInput {
  items: ContextMenuItemInput[];
}

export interface ContextMenuSyncOutput {
  syncedCount: number;
  removedCount: number;
  servicesDir: string;
  flushed: boolean;
  managedIds: string[];
}

export interface ContextMenuRemoveInput {
  id: string;
}

export interface ContextMenuRemoveOutput {
  removed: boolean;
  id: string;
  servicesDir: string;
  flushed: boolean;
}

export interface OwnershipMetadata {
  owner: string;
  version: number;
  id: string;
  name: string;
  order: number;
  scope?: MenuScope;
  actionKind?: MenuActionKind;
}

export const CONTEXT_MENU_CONTRACT = {
  "name": "maka.context_menu.ContextMenu",
  "version": 1,
  "transport": "remote",
  "interface": {
    "kind": "service",
    "methods": {
      "list": {
        "mode": "query",
        "input": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ContextMenuListInput",
          "type": "object",
          "additionalProperties": false,
          "properties": {}
        },
        "output": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ContextMenuListOutput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "supported",
            "platform",
            "servicesDir",
            "managed",
            "external",
            "installedApps"
          ],
          "properties": {
            "supported": {
              "type": "boolean"
            },
            "platform": {
              "type": "string",
              "enum": [
                "macos",
                "windows",
                "linux"
              ]
            },
            "servicesDir": {
              "type": "string"
            },
            "managed": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/ManagedContextMenuEntry"
              }
            },
            "external": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/ExternalContextMenuEntry"
              }
            },
            "installedApps": {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          },
          "$defs": {
            "ManagedContextMenuEntry": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "id",
                "name",
                "order",
                "path"
              ],
              "properties": {
                "id": {
                  "type": "string"
                },
                "name": {
                  "type": "string"
                },
                "order": {
                  "type": "integer",
                  "format": "uint32",
                  "minimum": 0
                },
                "path": {
                  "type": "string"
                },
                "scope": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "enum": [
                    "all",
                    "files",
                    "folders",
                    null
                  ]
                },
                "actionKind": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "enum": [
                    "new_file",
                    "open_with",
                    "copy_path",
                    "custom_command",
                    null
                  ]
                }
              }
            },
            "ExternalContextMenuEntry": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "name",
                "path"
              ],
              "properties": {
                "name": {
                  "type": "string"
                },
                "path": {
                  "type": "string"
                }
              }
            }
          }
        },
        "resources": {}
      },
      "sync": {
        "mode": "mutation",
        "input": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ContextMenuSyncInput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "items"
          ],
          "properties": {
            "items": {
              "type": "array",
              "items": {
                "$ref": "#/$defs/ContextMenuItemInput"
              }
            }
          },
          "$defs": {
            "ContextMenuItemInput": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "id",
                "name",
                "enabled",
                "scope",
                "actionKind"
              ],
              "properties": {
                "id": {
                  "type": "string"
                },
                "name": {
                  "type": "string"
                },
                "enabled": {
                  "type": "boolean"
                },
                "scope": {
                  "type": "string",
                  "enum": [
                    "all",
                    "files",
                    "folders"
                  ]
                },
                "actionKind": {
                  "type": "string",
                  "enum": [
                    "new_file",
                    "open_with",
                    "copy_path",
                    "custom_command"
                  ]
                },
                "extension": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "default": null
                },
                "defaultName": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "default": null
                },
                "template": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "default": null
                },
                "appPath": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "default": null
                },
                "command": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "default": null
                }
              }
            }
          }
        },
        "output": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ContextMenuSyncOutput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "syncedCount",
            "removedCount",
            "servicesDir",
            "flushed",
            "managedIds"
          ],
          "properties": {
            "syncedCount": {
              "type": "integer",
              "format": "uint32",
              "minimum": 0
            },
            "removedCount": {
              "type": "integer",
              "format": "uint32",
              "minimum": 0
            },
            "servicesDir": {
              "type": "string"
            },
            "flushed": {
              "type": "boolean"
            },
            "managedIds": {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          }
        },
        "resources": {}
      },
      "remove": {
        "mode": "mutation",
        "input": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ContextMenuRemoveInput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "id"
          ],
          "properties": {
            "id": {
              "type": "string"
            }
          }
        },
        "output": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "title": "ContextMenuRemoveOutput",
          "type": "object",
          "additionalProperties": false,
          "required": [
            "removed",
            "id",
            "servicesDir",
            "flushed"
          ],
          "properties": {
            "removed": {
              "type": "boolean"
            },
            "id": {
              "type": "string"
            },
            "servicesDir": {
              "type": "string"
            },
            "flushed": {
              "type": "boolean"
            }
          }
        },
        "resources": {}
      }
    }
  }
} as const;
