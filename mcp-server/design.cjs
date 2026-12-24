#!/usr/bin/env node
'use strict';
require('./index.cjs').main({
  name:'tinkercad-3d-mcp',port:47322,tools:require('./design-tools.cjs'),
  instructions:'Start with design_list_projects then design_get_scene. Always target a single tabId. Use millimeters, Z up. Wait for pending saves and geometry to settle before verifying. Only delete requested shapes.',
});
