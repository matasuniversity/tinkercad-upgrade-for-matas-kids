'use strict';

const target = {
  tabId: {type: 'integer', description: 'Tab from circuits_list_projects.'},
  device: {type: 'string', description: 'Board ID from circuits_list_projects. Optional for a single board.'},
};

const layoutOptions = {
  tabId: target.tabId,
  spacing: {type:'number',minimum:3,maximum:30,default:5,description:'Preferred wire pitch in editor units.'},
  preview: {type:'boolean',description:'Calculate proposed changes and metrics without modifying the design.'},
};
const TOOLS = [
  ...['autoroute','organize_layout'].map(command=>({
    name:'circuits_'+command,
    description:command==='autoroute'
      ? 'Tidy all editable wires after building a circuit. Preserves connections, positions and existing colors by default; automatically adapts pitch and repairs close parallels.'
      : 'Tidy a component layout: separate colliding parts (deliberate arrangements such as shapes survive; a piled board falls back to connectivity-layered rows), reroute wires and recolor them by pin role by default (recolor:false keeps colors). Use when rearrangement is requested. Preview first.',
    inputSchema:{type:'object',properties:{...layoutOptions,recolor:{type:'boolean',description:'Reassign colors by pin role. Defaults to false for autoroute and true for organize_layout.'}}}
  })),
  {
    name:'circuits_validate_layout',
    description:'Check layout for diagonals, crossings, overlaps, tight spacing and obstructions. Does not check electrical correctness.',
    inputSchema:{type:'object',properties:{tabId:target.tabId,spacing:layoutOptions.spacing}}
  },
  {
    name:'circuits_route_wire',
    description:'Reroute one wire by ID. Omit bends, or pass an empty array, for automatic routing; or specify intermediate points in breadboard coordinates.',
    inputSchema:{type:'object',required:['wireId'],properties:{
      ...layoutOptions,wireId:{type:'string'},color:{type:'string'},
      bends:{type:'array',maxItems:256,items:{type:'object',required:['x','y'],properties:{x:{type:'number'},y:{type:'number'}}}}
    }}
  },
  {
    name: 'circuits_list_projects',
    description: 'Start here. Discover open Circuits editors, tab IDs, boards, simulation states and tabs needing reload.',
    inputSchema: {type: 'object', properties: {}},
  },
  {
    name: 'circuits_get_blocks',
    description: 'Read the board program: mode (blocks or text), Blockly XML, block IDs, revision and generated source. Text-only programs are returned without XML.',
    inputSchema: {type: 'object', properties: target},
  },
  {
    name: 'circuits_block_catalog',
    description: 'Search native Blockly toolbox templates by type or category for the selected board.',
    inputSchema: {type: 'object', properties: {...target, query: {type: 'string'}}},
  },
  {
    name: 'circuits_edit_blocks',
    description: 'Create or edit a program as native Blockly blocks. Read revision with circuits_get_blocks first. Supply full xml (replaces/creates the whole program as blocks, even when the current program is text) or ordered operations: set changes a field, insert/move attaches after target or into its named statement/input (slot), remove preserves successors. Preview generates code. Stop simulation first. For plain Arduino C++ use circuits_update_component code.',
    inputSchema: {type: 'object', required: ['revision'], properties: {
      ...target, revision: {type: 'string', description: 'From circuits_get_blocks.'},
      xml: {type: 'string', description: 'Complete Blockly <xml> document. Use IDs for blocks referenced by later edits.'},
      operations: {type: 'array', minItems: 1, items: {type: 'object', required: ['op'], properties: {
        op: {enum: ['set', 'insert', 'move', 'remove']}, id: {type: 'string'},
        field: {type: 'string'}, value: {type: 'string'}, target: {type: 'string'},
        slot: {type: 'string'}, xml: {type: 'string', description: 'One block element for insert.'},
      }}},
      preview: {type: 'boolean', description: 'Generate code and restore the previous workspace without saving.'},
    }},
  },
  {
    name: 'circuits_status',
    description: 'Check connection status to the open Tinkercad Circuits tab, simulation state, and component/wire counts.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_get_summary',
    description: 'Read all components (id, name, type, position, properties) and wire connections from the open circuit.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_get_device',
    description: 'Read detailed information for one component by ID or name, including terminals, properties, and code if programmable.',
    inputSchema: {
      type: 'object',
      required: ['device'],
      properties: {
        device: { type: 'string', description: 'Component ID or name (e.g., "R1" or "U1").' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_list_catalog',
    description: 'Search available Tinkercad Circuits component types from the loaded device dictionary.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional substring filter by ID, name, or description.' },
        limit: { type: 'number', description: 'Maximum results (1-200, default 40).' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_add_component',
    description: 'Add a new component to the open circuit using its Tinkercad deviceId.',
    inputSchema: {
      type: 'object',
      required: ['deviceId'],
      properties: {
        deviceId: { type: 'string', description: 'Device ID from circuits_list_catalog.' },
        name: { type: 'string', description: 'Optional component label/name.' },
        x: { type: 'number', description: 'Optional breadboard X coordinate.' },
        y: { type: 'number', description: 'Optional breadboard Y coordinate.' },
        rotation: { type: 'number', description: 'Optional rotation in degrees.' },
        properties: { type: 'object', description: 'Optional initial component properties.' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_update_component',
    description: 'Move, rotate, rename, update properties, or replace the program of an existing component. The code field writes plain Arduino C++ through the Tinkercad text editor (Text mode, persists on reload); use circuits_edit_blocks to program with Blockly blocks.',
    inputSchema: {
      type: 'object',
      required: ['device'],
      properties: {
        device: { type: 'string', description: 'Component ID or name.' },
        name: { type: 'string', description: 'New component label/name.' },
        x: { type: 'number', description: 'New breadboard X coordinate.' },
        y: { type: 'number', description: 'New breadboard Y coordinate.' },
        rotation: { type: 'number', description: 'New rotation in degrees.' },
        properties: { type: 'object', description: 'Property key/value updates.' },
        code: { type: 'string', description: 'Plain source code (Arduino C++) for a programmable board, saved in Text mode. Use circuits_edit_blocks for Blockly blocks.' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_remove_component',
    description: 'Remove a component from the open circuit by ID or name.',
    inputSchema: {
      type: 'object',
      required: ['device'],
      properties: {
        device: { type: 'string', description: 'Component ID or name.' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_add_wire',
    description: 'Create a wire connecting two component terminals. Routes it with right angles and colors it by pin role (5V red, GND black, 3.3V orange, signals green, analog yellow, buses blue) unless overridden.',
    inputSchema: {
      type: 'object',
      required: ['from', 'to'],
      properties: {
        from: {
          type: 'object',
          required: ['device', 'terminal'],
          properties: {
            device: { type: 'string', description: 'Source component ID or name.' },
            terminal: { type: 'string', description: 'Source terminal name, ID, spid, or bbid.' },
          },
        },
        to: {
          type: 'object',
          required: ['device', 'terminal'],
          properties: {
            device: { type: 'string', description: 'Target component ID or name.' },
            terminal: { type: 'string', description: 'Target terminal name, ID, spid, or bbid.' },
          },
        },
        route: {type:'boolean',default:true,description:'Automatically use right angles and avoid components.'},
        color: { type: 'string', description: 'Optional color override. Defaults to pin role.' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_remove_wire',
    description: 'Remove a wire from the open circuit by its ID.',
    inputSchema: {
      type: 'object',
      required: ['wireId'],
      properties: {
        wireId: { type: 'string', description: 'Wire ID from circuits_get_summary.' },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_simulation',
    description: 'Start, stop, toggle, or query the Tinkercad Circuits simulation.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'stop', 'toggle', 'status'],
          description: 'Simulation control action.',
        },
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
  {
    name: 'circuits_export_json',
    description: 'Export the serialized circuit JSON from the open Tinkercad Circuits editor.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Optional Chrome tab ID.' },
      },
    },
  },
];

const TOOL_TO_COMMAND = {
  circuits_list_projects: 'list_projects',
  circuits_get_blocks: 'get_blocks',
  circuits_block_catalog: 'block_catalog',
  circuits_edit_blocks: 'edit_blocks',
  circuits_status: 'status',
  circuits_get_summary: 'get_summary',
  circuits_get_device: 'get_device',
  circuits_list_catalog: 'list_catalog',
  circuits_add_component: 'add_component',
  circuits_update_component: 'update_component',
  circuits_remove_component: 'remove_component',
  circuits_route_wire: 'route_wire',
  circuits_autoroute: 'autoroute',
  circuits_organize_layout: 'organize_layout',
  circuits_validate_layout: 'validate_layout',
  circuits_add_wire: 'add_wire',
  circuits_remove_wire: 'remove_wire',
  circuits_simulation: 'simulation',
  circuits_export_json: 'export_json',
};

async function callTool(bridge, name, args = {}) {
  const command = Object.hasOwn(TOOL_TO_COMMAND, name) ? TOOL_TO_COMMAND[name] : null;
  if (!command) {
    throw new Error(`Unknown tool: ${name}`);
  }
  if (command === 'list_projects' && !bridge.isConnected()) {
    for (let i = 0; i < 60 && !bridge.isConnected(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  }
  if ((command === 'list_projects' || name === 'circuits_status') && !bridge.isConnected()) {
    return {
      extensionConnected: false,
      message: 'Chrome extension is not connected to ws://127.0.0.1:47321/ws. Load the extension and open Tinkercad Circuits.',
    };
  }
  return bridge.call(command, args || {});
}

module.exports = { TOOLS, TOOL_TO_COMMAND, callTool };
