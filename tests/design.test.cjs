const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');

for (const [file,prefix,other] of [['design','design','circuits'],['index','circuits','design']]) {
  test(prefix+' advertises and executes only its profile',{timeout:8000},async t=>{
    const child=spawn(process.execPath,[require.resolve('../mcp-server/'+file+'.cjs')],{
      env:{...process.env,TINKERCAD_MCP_PORT:'0'},windowsHide:true,
    });
    t.after(()=>child.kill());
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let id=0;
    async function rpc(method,params={}) {
      child.stdin.write(JSON.stringify({id:++id,jsonrpc:'2.0',method,params})+'\n');
      return JSON.parse((await lines.next()).value).result;
    }
    assert.ok(!(await rpc('initialize')).instructions.includes(other+'_'));
    const {tools}=await rpc('tools/list');
    assert.ok(tools.length && tools.every(tool=>tool.name.startsWith(prefix+'_')));
    if(prefix==='design') {
      assert.equal(tools.length,5);
      assert.ok((await rpc('tools/call',{name:'design_add',arguments:{}})).isError);
    }
    assert.ok((await rpc('tools/call',{name:other+'_list_projects'})).isError);
  });
}

test('3D page bridge refuses bad batches, stale IDs, busy and read-only edits before recording',()=>{
  let receive,reply,records=0;
  const window={addEventListener:(name,fn)=>receive=fn,postMessage:m=>reply=m};
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/design.js'),'utf8'),
    {window,location:{pathname:'/things/test/edit'}});
  const root={isEditable:true,shareJsDoc:{},rec(){records++}};
  const m={root,zUp:true,docId:'test',data:{rootNode:{get:()=>({children:[]})}},
    state:{get:()=> 'idle'},activeViewMode:{get:()=>1}};
  class Application { configure(){this.editor3D={_editor3DModel:m};} }
  window.WebCAD3DEditor={TinkercadApplication:Application};
  new Application().configure();
  function run(command,params={}) {
    receive({source:window,data:{id:1,source:'matas-circuits-mcp-relay',command,params}});
    return reply;
  }
  assert.equal(run('design_status').result.shapeCount,0);
  for(const bad of [{type:'unknown'},{type:'box',size:[1,0,2]},{type:'cone',color:'bad'}])
    assert.equal(run('design_add',{shapes:[{type:'sphere'},bad]}).ok,false);
  assert.match(run('design_action',{action:'delete',ids:['missing']}).error,/Unknown/);
  root.recStarted=true;
  assert.equal(run('design_add',{shapes:[{type:'box'}]}).ok,false);
  root.recStarted=false;
  root.isEditable=false;
  assert.equal(run('design_action',{action:'undo'}).ok,false);
  assert.equal(records,0);
});

test('packaged icons match Chrome size declarations',()=>{
  const manifest=require('../extension/manifest.json');
  assert.deepEqual(manifest.icons,manifest.action.default_icon);
  for(const [size,file] of Object.entries(manifest.icons)) {
    const png=fs.readFileSync(require.resolve('../extension/'+file));
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[+size,+size]);
  }
});
