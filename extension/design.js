(() => {
  'use strict';
  // Capture only the editable application during its normal initialization.
  let app;
  if (/^\/things\/[^/]+\/edit\/?$/.test(location.pathname)) {
    const bind = api => {
      const proto = api?.TinkercadApplication?.prototype;
      if (!proto?.configure) return;
      const configure = proto.configure;
      proto.configure = function(...args) {
        app = this;
        return configure.apply(this, args);
      };
    };
    if (window.WebCAD3DEditor) bind(window.WebCAD3DEditor);
    else Object.defineProperty(window, 'WebCAD3DEditor', {configurable:true,set(api){
      Object.defineProperty(window, 'WebCAD3DEditor',{configurable:true,writable:true,value:api});
      bind(api);
    }});
  }
  const children = node => {
    const list = [];
    node.children.forEach(child => list.push(child));
    return list;
  };
  const round = v => v.toArray().map(x=>Number(x.toFixed(5)));
  function bounds(node) {
    const g = node.model?.geometry?.get?.();
    if (!g?.computeBoundingBox) return null;
    if (!g.boundingBox) g.computeBoundingBox();
    return g.boundingBox?.clone().applyMatrix4(node.getMatrix());
  }
  function describe(node) {
    const box = bounds(node);
    const color = node.tags.get('renderingMaterial')?.color;
    const type = node.dataType.get();
    return {
      id:node.versions_id, type:type==='preset' ? node.params.get('id') : type,
      group:type==='csg' ? ['bundle','union','intersect'][node.params.get('groupType')??1] : undefined,
      children:type==='csg' ? children(node).map(n=>n.versions_id) : undefined,
      position:box && round(box.getCenter(new THREE.Vector3()).setZ(box.min.z)),
      size:box && round(box.getSize(new THREE.Vector3())),
      color:Number.isInteger(color) ? '#'+color.toString(16).padStart(6,'0') : undefined,
      hole:node.tags.get('volumePolarity')===-1, selected:!!node.model?.selected?.get(),
      locked:!!node.model?.hasLock?.(7), busy:!box || !!node.model?.busy?.get(),
      error:!!node.model?.error?.get(),
    };
  }
  function checkVector(value, positive=false) {
    if (!Array.isArray(value) || value.length!==3 ||
        !value.every(x=>Number.isFinite(x) && Math.abs(x)<=1000 && (!positive || x>=0.01))) {
      throw Error('Expected three finite coordinates within ±1000, sizes at least 0.01');
    }
  }
  function validate(p, adding) {
    if (adding && !['box','sphere','cylinder','cone'].includes(p.type)) throw Error('Unsupported primitive');
    if (p.color!==undefined && (typeof p.color!=='string'||!/^#[0-9a-f]{6}$/i.test(p.color))) throw Error('Use #RRGGBB');
    if (p.hole!==undefined && typeof p.hole!=='boolean') throw Error('Expected boolean hole');
    for (const key of ['position','size','rotate']) if (p[key]!==undefined) checkVector(p[key],key==='size');
  }
  const translate = (x,y,z)=>new THREE.Matrix4().makeTranslation(x,y,z);
  function transform(matrix, raw, p) {
    const box = ()=>raw.clone().applyMatrix4(matrix);
    const center = box().getCenter(new THREE.Vector3());
    const around = operation => matrix.premultiply(translate(-center.x,-center.y,-center.z))
      .premultiply(operation).premultiply(translate(center.x,center.y,center.z));
    if (p.size) {
      const old = box().getSize(new THREE.Vector3()).toArray();
      if (old.some(x=>x<1e-6)) throw Error('Cannot resize flat geometry');
      around(new THREE.Matrix4().makeScale(...p.size.map((x,i)=>x/old[i])));
    }
    if (p.rotate) around(new THREE.Matrix4().makeRotationFromEuler(
      new THREE.Euler(...p.rotate.map(x=>x*Math.PI/180),'ZYX')));
    if (p.position) {
      const [x,y,z]=p.position;
      matrix.premultiply(translate(x-center.x,y-center.y,z-box().min.z));
    }
    const result=box();
    if (![...result.min.toArray(),...result.max.toArray()].every(x=>Math.abs(x)<=1000.00001))
      throw Error('Shape exceeds the 3D workspace');
    return matrix;
  }
  function style(node,p) {
    if (p.color) {
      const material=node.getRenderingMaterial().clone();
      material.color.setHex(parseInt(p.color.slice(1),16));
      node.setRenderingMaterial(material);
      if (node.tags.get('isMulticolor')) node.tags.put('isMulticolor',false);
    }
    if (p.hole!==undefined) node.tags.put('volumePolarity',p.hole?-1:1);
  }
  function record(root,fn) {
    root.rec();
    try { fn(); root.stopRec(); }
    catch (err) { if (root.recStarted) root.cancelRec(true); throw err; }
  }
  function execute(command,p) {
    const m=app?.editor3D?._editor3DModel;
    const root=m?.root, data=m?.data, top=data?.rootNode?.get();
    const ready=!!(top && root.shareJsDoc && m.docId && m.zUp);
    if (command==='design_status') return {ready,editable:!!root?.isEditable,shapeCount:ready?children(top).length:0};
    if (!ready) throw Error('Wait for 3D Design to load');
    const nodes=children(top);
    const scene=()=>({idle:m.state.get()==='idle' && !root.recStarted,pendingSaves:app.hasPendingSaves(),shapes:children(top).map(describe)});
    if (command==='design_get_scene') return scene();
    if (!root.isEditable || root.recStarted || m.state.get()!=='idle' || m.activeViewMode.get()===2)
      throw Error('3D editor must be editable, idle and outside a group');
    const find=id=>{
      const node=nodes.find(n=>n.versions_id===id);
      if (!node?.model) throw Error('Unknown top-level ID. Read scene again.');
      return node;
    };
    const check=(node,mask)=>{
      if (node.model.hasLock(mask) || node.model.busy.get()) throw Error('Locked or busy shape');
    };
    if (command==='design_add') {
      if (!Array.isArray(p.shapes)||!p.shapes.length||p.shapes.length>100) throw Error('Expected 1–100 shapes');
      p.shapes.forEach(s=>validate(s,true));
      const plans=p.shapes.map(s=>{
        // Preset meshes use Y up, the document uses Z up.
        const raw=new THREE.Box3(new THREE.Vector3(-10,0,-10),new THREE.Vector3(10,20,10));
        return transform(m.matrix.clone(),raw,s);
      });
      record(root,()=>p.shapes.forEach((s,i)=>{
        const node=data.createNode('preset',{id:s.type});
        node.setRenderingMaterial();
        style(node,s);
        node.matrix.set(Array.from(plans[i].elements));
        data.addNode(node);
      }));
    } else if (command==='design_update') {
      const node=find(p.id);
      validate(p,false);
      const move=p.position||p.rotate||p.size;
      if (!move && !p.color && p.hole===undefined) throw Error('Specify a change');
      check(node,(move?7:0)|(p.color||p.hole!==undefined?64:0));
      if (move && !bounds(node)) throw Error('Wait for geometry');
      const matrix=move && transform(node.getMatrix(),node.model.geometry.get().boundingBox,p);
      record(root,()=>{ if(matrix) node.matrix.set(Array.from(matrix.elements)); style(node,p); });
    } else if (command==='design_action') {
      const {action,ids=[]}=p;
      if (!Array.isArray(ids)||new Set(ids).size!==ids.length) throw Error('Expected unique IDs');
      const chosen=ids.map(find), models=chosen.map(n=>n.model);
      if (['undo','redo','fit'].includes(action)) {
        if (ids.length) throw Error('This action applies to the whole scene');
        if (action==='fit') app.editor3D.fitToView();
        else root[action]();
      } else {
        if (!ids.length) throw Error('Select shapes by ID');
        if (action==='delete') {
          chosen.forEach(n=>check(n,8));
          record(root,()=>chosen.forEach(n=>n.model.removeSelf()));
        } else if (action==='duplicate') {
          const offset=p.offset??[10,10,0];
          checkVector(offset);
          chosen.forEach(n=>{
            check(n,7);
            const box=bounds(n);
            if (!box) throw Error('Wait for geometry');
            transform(translate(...offset),box,{});
          });
          record(root,()=>chosen.forEach(n=>{
            const copy=n.clone();
            copy.applyMatrix(translate(...offset));
            data.addNode(copy);
          }));
        } else if (action==='select') {
          chosen.forEach(n=>check(n,128));
          const selection=chosen[0].model.selectionBoundingBoxModel.selection;
          selection.selectItems(models);
        } else {
          const group=['bundle','union','intersect'].indexOf(action);
          const split=action==='ungroup';
          if (split ? ids.length!==1 || chosen[0].dataType.get()!=='csg' : group<0 || ids.length<2)
            throw Error('Choose at least two shapes to group or a single group to ungroup');
          chosen.forEach(n=>check(n,split?32:16));
          const key=Array.from(m._container.entries.keys()).find(k=>k.prototype?.union && k.prototype?.ungroup);
          if (!key) throw Error('Group controller unavailable');
          const controller=m._container.get(key);
          if (split) controller.ungroup(models);
          else controller.group(group,models);
          if (children(top).some(n=>chosen.includes(n))) throw Error('Editor declined grouping');
        }
      }
    } else throw Error('Unknown 3D operation');
    const after=children(top);
    return {created:after.filter(n=>!nodes.includes(n)).map(n=>n.versions_id),
      shapeCount:after.length,pendingSaves:app.hasPendingSaves()};
  }
  window.addEventListener('message', ({source,data})=>{
    if (source!==window || data?.source!=='matas-circuits-mcp-relay' ||
        typeof data.command!=='string' || !data.command.startsWith('design_')) return;
    const reply={id:data.id,source:'matas-circuits-mcp-page'};
    try {
      const result=execute(data.command,data.params||{});
      window.postMessage({...reply,ok:true,result},'*');
    } catch(e) { window.postMessage({...reply,ok:false,error:e.message},'*'); }
  });
})();
