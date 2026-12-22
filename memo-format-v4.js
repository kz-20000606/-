(function(root){
  'use strict';
  const fields=['bold','highlight','highlightColor','underline','color','size'];
  const highlights=['red','blue','yellow','green'];
  const colors=['red','blue','green','purple'];
  const sizes=['small','large','xlarge'];
  const blockTags=new Set(['DIV','P','LI','SECTION','UL','OL']);
  const clean=style=>{
    const result={};
    for(const field of ['bold','highlight','underline'])if(style?.[field]===true)result[field]=true;
    // Old yellow highlights remain byte-compatible (highlight:true alone).
    if(result.highlight&&highlights.includes(style?.highlightColor)&&style.highlightColor!=='yellow')result.highlightColor=style.highlightColor;
    if(colors.includes(style?.color))result.color=style.color;
    if(sizes.includes(style?.size))result.size=style.size;
    return result;
  };
  const equal=(a,b)=>fields.every(field=>a[field]===b[field]);
  function append(runs,start,end,style){
    style=clean(style);
    if(end<=start||!Object.keys(style).length)return;
    const last=runs.at(-1);
    if(last&&last.end===start&&equal(last,style))last.end=end;
    else runs.push({start,end,...style});
  }
  // Runs are disjoint UTF-16 ranges against the existing plain text, never HTML.
  function normalize(text,runs){
    if(!Array.isArray(runs))return [];
    let end=0;
    const result=[];
    for(const run of runs){
      if(!run||!Number.isSafeInteger(run.start)||!Number.isSafeInteger(run.end))continue;
      if(run.start<end||run.end>text.length||run.start>=run.end)continue;
      append(result,run.start,run.end,run);
      end=run.end;
    }
    return result;
  }
  function segments(text,runs){
    let end=0;
    const result=[];
    for(const run of normalize(text,runs)){
      if(run.start>end)result.push({start:end,end:run.start,style:{}});
      result.push({start:run.start,end:run.end,style:clean(run)});
      end=run.end;
    }
    if(end<text.length)result.push({start:end,end:text.length,style:{}});
    return result;
  }
  function apply(text,runs,start,end,field,value){
    if(!fields.includes(field)||start<0||end>text.length||start>=end)return normalize(text,runs);
    const pieces=segments(text,runs);
    const covered=pieces.filter(p=>p.start<end&&p.end>start);
    if(value==='toggle'){
      value=!covered.every(p=>p.style[field]===true);
      if(field==='highlight'&&value){field='highlightColor';value='yellow';}
    }
    const result=[];
    for(const part of pieces){
      const a=Math.max(part.start,start),b=Math.min(part.end,end);
      if(a>=b){append(result,part.start,part.end,part.style);continue;}
      append(result,part.start,a,part.style);
      const style={...part.style,[field]:value};
      if(field==='highlightColor'){style.highlight=highlights.includes(value);}
      append(result,a,b,style);
      append(result,b,part.end,part.style);
    }
    return result;
  }
  function rebase(before,after,runs){
    if(before===after)return normalize(before,runs);
    let left=0,right=0;
    while(left<Math.min(before.length,after.length)&&before[left]===after[left])left++;
    while(right<Math.min(before.length,after.length)-left&&before.at(-1-right)===after.at(-1-right))right++;
    const result=[],offset=after.length-before.length;
    for(const r of normalize(before,runs)){
      append(result,r.start,Math.min(left,r.end),r);
      append(result,Math.max(before.length-right,r.start)+offset,r.end+offset,r);
    }
    return result;
  }
  function setNoteRuns(note,runs){
    const next=normalize(note.text||'',runs);
    if(next.length)note.formatRuns=next;
    else delete note.formatRuns;
  }
  function appendEditorText(target,text){
    const doc=target.ownerDocument;
    for(const [i,line] of text.split('\n').entries()){
      if(i){
        const br=doc.createElement('br');br.dataset.memoBreak='1';
        target.append(br);
      }
      if(line)target.append(line);
    }
  }
  function keepTail(el){
    const tail=el.querySelector('br[data-memo-tail]');
    const nodes=[...el.querySelectorAll('br[data-memo-break]')];
    const last=nodes.at(-1);
    if(!last || !read(el).text.endsWith('\n')){tail?.remove();return;}
    if(!tail){
      const placeholder=el.ownerDocument.createElement('br');
      placeholder.dataset.memoTail='1';el.append(placeholder);
    }
  }
  function render(el,text,runs,editing=false){
    const doc=el.ownerDocument;
    const out=doc.createDocumentFragment();
    for(const p of segments(text,runs)){
      const value=text.slice(p.start,p.end);
      if(!Object.keys(p.style).length){if(editing)appendEditorText(out,value);else out.append(value);continue;}
      const span=doc.createElement('span');
      for(const [key,val] of Object.entries(p.style)){
        span.classList.add('memo-format-'+key+'-'+val);
        span.dataset[key]=String(val);
      }
      if(editing)appendEditorText(span,value);else span.textContent=value;
      out.append(span);
    }
    el.replaceChildren(out);
    if(editing)keepTail(el);
  }
  function renderLegacy(el,text){
    const doc=el.ownerDocument;
    const lines=text.split('\n'),fragment=doc.createDocumentFragment();
    for(let i=0;i<lines.length;i++){
      if(i)fragment.append(doc.createElement('br'));
      fragment.append(lines[i]);
    }
    el.replaceChildren(fragment);
  }
  function renderNote(el,text,runs){
    const valid=normalize(text,runs);
    el.classList.toggle('memo-format-rendered',valid.length>0);
    if(valid.length)render(el,text,valid);else renderLegacy(el,text);
  }
  function read(el){
    let text='';
    const runs=[];
    function put(value,style){
      value=value.replace(/\r\n?/g,'\n');
      const start=text.length;text+=value;append(runs,start,text.length,style);
    }
    function visit(node,parent){
      if(node.nodeType===3){put(node.nodeValue||'',parent);return;}
      if(node.nodeType!==1)return;
      if(node.tagName==='BR'){
        // Mark explicit line breaks and ignore the caret placeholder.
        if(node.dataset.memoBreak || (!node.dataset.memoTail&&(node.nextSibling || (node.previousSibling && node.previousSibling.nodeName!=='BR'))))put('\n',parent);
        return;
      }
      const style={...parent};
      for(const key of fields){
        if(node.dataset?.[key]!==undefined)style[key]=['bold','underline','highlight'].includes(key)?node.dataset[key]==='true':node.dataset[key];
      }
      for(const child of node.childNodes){
        if(child.nodeType===1&&blockTags.has(child.tagName)&&(child.previousSibling||text)&&!text.endsWith('\n'))put('\n',style);
        visit(child,style);
        if(child.nodeType===1&&blockTags.has(child.tagName)&&child.nextSibling&&!text.endsWith('\n'))put('\n',style);
      }
    }
    // Treat a DocumentFragment as the root for selection prefixes.
    if(el.nodeType===11){
      const tmp=el.ownerDocument.createElement('div');tmp.append(el);el=tmp;
    }
    visit(el,{});
    return {text,runs};
  }
  function start(el,note,{save,cancel,toolbarHost,submit}={}){
    if(!el||el.isContentEditable)return null;
    const doc=el.ownerDocument,win=doc.defaultView;
    const cleanup=new win.AbortController(), opts={signal:cleanup.signal};
    let done=false,timer=0;
    const toolbar=doc.createElement('div');
    toolbar.className='memo-format-toolbar'+(toolbarHost?' memo-format-docked':'');
    toolbar.setAttribute('role','group');
    toolbar.setAttribute('aria-label','付箋の文字装飾');
    let selected=null;
    function selection(){
      const sel=win.getSelection();
      if(!sel?.rangeCount)return null;
      const r=sel.getRangeAt(0);
      if(!el.contains(r.startContainer)||!el.contains(r.endContainer))return null;
      const index=(node,offset)=>{
        const prefix=doc.createRange();
        prefix.selectNodeContents(el);prefix.setEnd(node,offset);
        return read(prefix.cloneContents()).text.length;
      };
      return {start:index(r.startContainer,r.startOffset),end:index(r.endContainer,r.endOffset)};
    }
    function setSelection(start,end){
      el.focus({preventScroll:true});
      function point(offset){
        const walker=doc.createTreeWalker(el,win.NodeFilter.SHOW_TEXT|win.NodeFilter.SHOW_ELEMENT);
        let node,total=0,last=[el,0];
        while((node=walker.nextNode())){
          if(node.nodeType===3){
            const length=node.nodeValue.length;
            if(offset<=total+length)return [node,offset-total];
            total+=length;last=[node,length];
          }else if(node.matches('br[data-memo-break]')){
            const parent=node.parentNode,index=[...parent.childNodes].indexOf(node);
            if(offset===total)return [parent,index];
            total++;last=[parent,index+1];
            if(offset===total)return last;
          }
        }
        return last;
      }
      const range=doc.createRange();
      range.setStart(...point(start));range.setEnd(...point(end));
      const s=win.getSelection();
      s.removeAllRanges();s.addRange(range);
    }
    function remember(){
      const range=selection();
      if(range)selected=range;
      const hasSelection=!!selected&&selected.start!==selected.end;
      for(const item of controls)item.setAttribute('aria-disabled',String(!hasSelection));
      const {text,runs}=hasSelection?read(el):{text:'',runs:[]};
      const parts=segments(text,runs).filter(p=>p.start<selected.end&&p.end>selected.start);
      const common=key=>parts.length?parts.every(p=>p.style[key]===parts[0].style[key])?(parts[0].style[key]??'default'):'mixed':'';
      for(const [key,item] of toggleButtons)item.setAttribute('aria-pressed',common(key)===true?'true':common(key)==='mixed'?'mixed':'false');
      sizeSelect.value=common('size');
      const color=common('color');
      colorButton.dataset.color=color;
      colorButton.title='文字色'+(color?'：'+(color==='mixed'?'混在':colorLabels.get(color)):'');
      for(const [key,item] of colorButtons)item.setAttribute('aria-pressed',String(key===color));
      const effective=p=>p.style.highlight?(p.style.highlightColor||'yellow'):'none';
      const marker=parts.length?(parts.every(p=>effective(p)===effective(parts[0]))?effective(parts[0]):'mixed'):'';
      markerButton.dataset.marker=marker;
      markerButton.title='マーカー色'+(marker?'：'+(marker==='mixed'?'混在':markerLabels.get(marker)):'');
      for(const [key,item] of markerButtons)item.setAttribute('aria-pressed',String(key===marker));
    }
    function format(field,value){
      const current=selection();
      const range=current&&current.start!==current.end?current:selected;
      if(!range||range.start===range.end)return;
      const data=read(el);
      const runs=apply(data.text,data.runs,range.start,range.end,field,value);
      const scroll=el.scrollTop;
      render(el,data.text,runs,true);
      setSelection(range.start,range.end);
      el.scrollTop=scroll;
      selected=range;
      remember();
    }
    const controls=[],toggleButtons=[],colorButtons=[];
    const label=doc.createElement('label');
    label.className='memo-format-size-control';
    label.append('サイズ');
    const sizeSelect=doc.createElement('select');
    sizeSelect.setAttribute('aria-label','文字サイズ');
    for(const [key,title] of [['','選択'],['mixed','混在'],['small','86%'],['default','100%（標準）'],['large','118%'],['xlarge','138%']]){
      const option=doc.createElement('option');
      option.value=key;option.textContent=title;option.disabled=key===''||key==='mixed';
      sizeSelect.append(option);
    }
    sizeSelect.addEventListener('pointerdown',remember,opts);
    sizeSelect.addEventListener('change',()=>{
      if(sizes.includes(sizeSelect.value)||sizeSelect.value==='default')format('size',sizeSelect.value==='default'?undefined:sizeSelect.value);
    },opts);
    label.append(sizeSelect);
    controls.push(sizeSelect);toolbar.append(label);
    const toggles=doc.createElement('div');toggles.className='memo-format-toggles';
    for(const [field,label,short] of [['bold','太字','B'],['highlight','マーカー','マーカー'],['underline','下線','U']]){
      const button=doc.createElement('button');button.type='button';button.textContent=short;
      button.className='memo-format-tool-'+field;
      button.setAttribute('aria-label',label);button.title=label;
      button.addEventListener('pointerdown',e=>{remember();e.preventDefault();},opts);
      button.addEventListener('click',()=>format(field,'toggle'),opts);
      toggles.append(button);controls.push(button);toggleButtons.push([field,button]);
    }
    const markerLabels=new Map([['red','赤'],['blue','青'],['yellow','黄'],['green','緑'],['none','なし']]);
    const markerButton=doc.createElement('button');
    markerButton.type='button';markerButton.className='memo-format-marker-trigger';
    markerButton.setAttribute('aria-label','マーカー色');markerButton.setAttribute('aria-expanded','false');
    const markerIcon=doc.createElement('span');markerIcon.className='memo-format-marker-icon';markerIcon.setAttribute('aria-hidden','true');markerIcon.textContent='▾';
    markerButton.append(markerIcon);controls.push(markerButton);
    toggles.insertBefore(markerButton,toggleButtons.find(([key])=>key==='underline')[1]);
    toolbar.append(toggles);
    const colorLabels=new Map([['default','標準'],['red','赤'],['blue','青'],['green','緑'],['purple','紫']]);
    const colorButton=doc.createElement('button');
    colorButton.type='button';colorButton.className='memo-format-color-trigger';
    colorButton.setAttribute('aria-label','文字色');colorButton.setAttribute('aria-expanded','false');
    const icon=doc.createElement('span');icon.textContent='A';icon.className='memo-format-color-icon';icon.setAttribute('aria-hidden','true');
    colorButton.append(icon,' 文字色 ▾');
    toolbar.append(colorButton);controls.push(colorButton);
    const palette=doc.createElement('div');palette.className='memo-format-palette';palette.hidden=true;
    palette.setAttribute('role','group');palette.setAttribute('aria-label','文字色の選択');
    for(const [key,name] of colorLabels){
      const button=doc.createElement('button');button.type='button';
      button.dataset.memoColor=key;
      const swatch=doc.createElement('span');swatch.className='memo-format-swatch';swatch.setAttribute('aria-hidden','true');
      button.append(swatch,name);
      button.addEventListener('pointerdown',e=>{remember();e.preventDefault();},opts);
      button.addEventListener('click',()=>{
        showPalette(false);
        format('color',key==='default'?undefined:key);
      },opts);
      palette.append(button);colorButtons.push([key,button]);
    }
    function showPalette(show){
      palette.hidden=!show;colorButton.setAttribute('aria-expanded',String(show));
      if(show)showMarker(false);
      if(!toolbarHost)position();
    }
    colorButton.addEventListener('pointerdown',e=>{remember();e.preventDefault();},opts);
    colorButton.addEventListener('click',()=>{
      if(!selected||selected.start===selected.end)return;
      const show=palette.hidden;
      showPalette(show);
      if(show)(colorButtons.find(([,item])=>item.getAttribute('aria-pressed')==='true')||colorButtons[0])[1].focus({preventScroll:true});
      else colorButton.focus({preventScroll:true});
    },opts);
    const markerButtons=[],markerPalette=doc.createElement('div');
    markerPalette.className='memo-format-palette memo-format-marker-palette';markerPalette.hidden=true;
    markerPalette.setAttribute('role','group');markerPalette.setAttribute('aria-label','マーカー色の選択');
    for(const [key,name] of markerLabels){
      const item=doc.createElement('button');item.type='button';item.dataset.memoMarker=key;
      const swatch=doc.createElement('span');swatch.className='memo-format-swatch';swatch.setAttribute('aria-hidden','true');
      item.append(swatch,name);
      item.addEventListener('pointerdown',e=>{remember();e.preventDefault();},opts);
      item.addEventListener('click',()=>{showMarker(false);format('highlightColor',key);},opts);
      markerPalette.append(item);markerButtons.push([key,item]);
    }
    function showMarker(show){
      markerPalette.hidden=!show;markerButton.setAttribute('aria-expanded',String(show));
      if(show)showPalette(false);
      if(!toolbarHost)position();
    }
    markerButton.addEventListener('pointerdown',e=>{remember();e.preventDefault();},opts);
    markerButton.addEventListener('click',()=>{
      if(!selected||selected.start===selected.end)return;
      const show=markerPalette.hidden;showMarker(show);
      if(show)(markerButtons.find(([,item])=>item.getAttribute('aria-pressed')==='true')||markerButtons[0])[1].focus({preventScroll:true});
      else markerButton.focus({preventScroll:true});
    },opts);
    toolbar.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&(!palette.hidden||!markerPalette.hidden)&&!e.isComposing){
        e.preventDefault();e.stopImmediatePropagation();
        if(!markerPalette.hidden){showMarker(false);markerButton.focus({preventScroll:true});}
        else {showPalette(false);colorButton.focus({preventScroll:true});}
      }
    },opts);
    const saveButton=doc.createElement('button');saveButton.type='button';saveButton.textContent='保存';
    saveButton.className='memo-format-save';
    if(!toolbarHost)toolbar.append(saveButton);
    toolbar.append(palette,markerPalette);
    function position(){
      if(!el.isConnected){finish(false);return;}
      const rect=el.getBoundingClientRect();
      const bar=toolbar.getBoundingClientRect();
      const left=Math.min(Math.max(rect.left,8),Math.max(8,win.innerWidth-bar.width-8));
      const above=rect.top-bar.height-8;
      const top=above>=8?above:Math.min(rect.bottom+6,Math.max(8,win.innerHeight-bar.height-8));
      toolbar.style.left=left+'px';toolbar.style.top=top+'px';
    }
    function finish(commit){
      if(done)return true;
      if(commit&&save&&!save(read(el)))return false;
      done=true;win.clearTimeout(timer);cleanup.abort();
      toolbar.remove();
      el.contentEditable='false';el.classList.remove('editing','memo-format-rendered');
      cancel?.();
      return true;
    }
    function leave(){
      win.clearTimeout(timer);
      timer=win.setTimeout(()=>{
        if(!toolbar.contains(doc.activeElement)&&!el.contains(doc.activeElement))finish(true);
      },0);
    }
    function insertPlain(value){
      const sel=win.getSelection();
      if(!value||!sel?.rangeCount||!el.contains(sel.anchorNode)||!el.contains(sel.focusNode))return;
      const r=sel.getRangeAt(0);
      r.deleteContents();
      const fragment=doc.createDocumentFragment();
      appendEditorText(fragment,value.replace(/\r\n?/g,'\n'));
      const last=fragment.lastChild;
      if(last){
        r.insertNode(fragment);r.setStartAfter(last);r.collapse(true);
        sel.removeAllRanges();sel.addRange(r);
        keepTail(el);
      }
      remember();
    }
    // Native typing and IME composition stay in the editor. Paste and line
    // breaks are stored as literal text; external HTML never becomes markup.
    el.addEventListener('beforeinput',e=>{
      if((e.inputType==='insertParagraph'||e.inputType==='insertLineBreak')&&!e.isComposing){
        e.preventDefault();insertPlain('\n');
      }
      if(e.inputType?.startsWith('format'))e.preventDefault();
    },opts);
    el.addEventListener('paste',e=>{e.preventDefault();insertPlain(e.clipboardData?.getData('text/plain')||'');},opts);
    el.addEventListener('drop',e=>e.preventDefault(),opts);
    doc.addEventListener('selectionchange',remember,opts);
    if(toolbarHost){
      // The dialog owns save/cancel; changing focus only changes the current selection.
      for(const node of [el,toolbar]){
        node.addEventListener('keydown',e=>{
          if(!e.isComposing&&e.keyCode!==229&&(e.ctrlKey||e.metaKey)&&e.key==='Enter'){
            e.preventDefault();submit?.();
          }
        },opts);
      }
    }else{
      win.addEventListener('scroll',position,{...opts,capture:true});
      win.addEventListener('resize',position,opts);
      for(const node of [el,toolbar]){
        node.addEventListener('focusout',leave,opts);
        node.addEventListener('keydown',e=>{
          if(e.isComposing||e.keyCode===229)return;
          if(e.key==='Escape'){e.preventDefault();finish(false);}
          else if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();finish(true);}
        },opts);
      }
      el.addEventListener('keydown',e=>{
        if(e.key==='Tab'&&!e.shiftKey&&!e.isComposing){e.preventDefault();controls[0].focus();}
      },opts);
      toolbar.addEventListener('keydown',e=>{
        if(e.key==='Tab'&&e.shiftKey&&e.target===controls[0]){
          e.preventDefault();el.focus({preventScroll:true});
        }
      },opts);
      doc.addEventListener('click',e=>{
        if(!el.contains(e.target)&&!toolbar.contains(e.target)){
          win.clearTimeout(timer);
          timer=win.setTimeout(()=>finish(true),0);
        }
      },{...opts,capture:true});
      saveButton.addEventListener('click',()=>finish(true),opts);
    }
    el.contentEditable='true';
    el.classList.add('editing','memo-format-rendered');
    render(el,note.text||'',note.formatRuns,true);
    (toolbarHost||doc.body).append(toolbar);
    setSelection((note.text||'').length,(note.text||'').length);
    remember();if(!toolbarHost)position();
    return {finish,readDraft:()=>read(el)};
  }
  const startDocked=(el,note,toolbarHost,submit)=>start(el,note,{toolbarHost,submit});
  const api={apply,normalize,rebase,read,renderNote,setNoteRuns,start,startDocked};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.SmartScheduleMemoFormat=api;
})(globalThis);
