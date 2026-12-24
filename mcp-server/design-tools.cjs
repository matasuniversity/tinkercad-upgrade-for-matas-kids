'use strict';
const tabId = {type:'integer'};
const vector = {type:'array',minItems:3,maxItems:3,items:{type:'number'}};
const props = {
  position:{...vector,description:'X,Y center and bottom Z in mm.'},
  size:{...vector,description:'World bounding dimensions X,Y,Z in mm before rotation.'},
  rotate:{...vector,description:'Relative X,Y,Z degrees around center.'},
  color:{type:'string',pattern:'^#[0-9a-fA-F]{6}$'},hole:{type:'boolean'},
};
const shapes = ['box','sphere','cylinder','cone'];
const actions = ['union','intersect','bundle','ungroup','duplicate','delete','select','fit','undo','redo'];
const object = (properties,required)=>({type:'object',properties,required,additionalProperties:false});
const tool = (name,description,properties={},required=[])=>({name:'design_'+name,description,
  inputSchema:name==='list_projects'?object({},[]):object({tabId,...properties},['tabId',...required])});
const TOOLS = [
  tool('list_projects','List open Tinkercad 3D editors.'),
  tool('get_scene','Read top-level IDs, geometry, selection and pending saves. Recheck after grouping.'),
  tool('add','Add basic solids or cutters in a single undo step. Defaults to 20 mm at origin.',
    {shapes:{type:'array',minItems:1,maxItems:100,items:object({type:{type:'string',enum:shapes},...props},['type'])}},['shapes']),
  tool('update','Resize, rotate, then place or recolor one shape or group.',{id:{type:'string'},...props},['id']),
  tool('action','Use IDs for shape actions. Union with holes subtracts. Bundle preserves colors. Ungroup one group. Duplicate accepts offset. Omit IDs for fit/undo/redo.',
    {action:{type:'string',enum:actions},ids:{type:'array',items:{type:'string'},uniqueItems:true},offset:vector},['action']),
];
async function callTool(bridge,name,args={}) {
  if (!TOOLS.some(t=>t.name===name)) throw Error('Unknown 3D tool');
  if (name!=='design_list_projects' && !Number.isInteger(args.tabId)) throw Error('Select tabId from design_list_projects');
  for(let i=0;i<65 && !bridge.isConnected();i++) await new Promise(resolve=>setTimeout(resolve,100));
  if (!bridge.isConnected()) {
    if (name==='design_list_projects') return {extensionConnected:false,message:'Open Chrome with Tinkercad Upgrade 0.7 or later.'};
    throw Error('3D extension disconnected');
  }
  return bridge.call(name,args);
}
module.exports={TOOLS,callTool};
