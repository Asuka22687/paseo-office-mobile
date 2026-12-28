export const imageGestures = `
(function(){
  var timer, held=false, x, y, active;
  function cancel(){ clearTimeout(timer); }
  function indexOfImage(img){
    var match=img && img.tagName==='IMG' && /#paseo-([0-9]+)$/.exec(img.getAttribute('src')||'');
    return match ? Number(match[1]) : 0;
  }
  document.addEventListener('pointerdown',function(e){
    cancel();
    held=false;
    var index=indexOfImage(e.target);
    if(!index || !e.isPrimary || e.button!==0)return;
    x=e.clientX; y=e.clientY;
    timer=setTimeout(function(){
      held=true;
      window.parent.postMessage({type:'saveImage',index:index},'*');
    },550);
  },true);
  document.addEventListener('pointermove',function(e){
    if(Math.abs(x-e.clientX)+Math.abs(y-e.clientY)>12) cancel();
  },true);
  ['pointerup','pointercancel','scroll'].forEach(function(name){document.addEventListener(name,cancel,true)});
  document.addEventListener('contextmenu',function(e){if(indexOfImage(e.target))e.preventDefault()},true);
  document.addEventListener('click',function(e){
    if(!indexOfImage(e.target))return;
    e.preventDefault(); e.stopImmediatePropagation();
    if(held){held=false;return}
    if(active){active.remove();active=null;return}
    active=document.createElement('div');
    active.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#101114f5;overflow:auto;display:flex';
    var img=document.createElement('img');
    img.src=e.target.src;
    img.style.cssText='margin:auto;max-width:none;max-height:none;flex:none;-webkit-touch-callout:none';
    active.appendChild(img);
    active.onclick=function(){active.remove();active=null};
    document.body.appendChild(active);
  },true);
})();
`;
