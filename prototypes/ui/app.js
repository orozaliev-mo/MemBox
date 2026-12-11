"use strict";
const $ = selector => document.querySelector(selector);
const root = document.documentElement;
const wall = $("#wall");
const dialog = $("#dialog");
const paths = {
  feed: '<rect x="3" y="3" width="7" height="10" rx="1.5"/><rect x="14" y="3" width="7" height="6" rx="1.5"/><rect x="3" y="17" width="7" height="4" rx="1"/><rect x="14" y="13" width="7" height="8" rx="1"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  saved: '<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  like: '<path d="M20.5 4.8a5.3 5.3 0 0 0-8.5 1.4 5.3 5.3 0 0 0-8.5-1.4C-.1 8.6 3.8 13.8 12 20c8.2-6.2 12.1-11.4 8.5-15.2Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
  moon: '<path d="M20.8 13.1A9 9 0 0 1 10.9 3.2a9 9 0 1 0 9.9 9.9Z"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>'
};
const icon = name => '<svg viewBox="0 0 24 24" aria-hidden="true">'+paths[name]+'</svg>';
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const data = [
  ["chelsea.png","Когда на созвоне сказали: «Включаем камеры»","kotofey","Коты",0.86],
  ["","Я: всего одна вкладка.\n\nБраузер: 47","ctrl_z","Работа",1.14],
  ["astronaut.png","Я полностью готов к походу за хлебом","orbita","Космос",0.78],
  ["coffee.png","Это мой план на утро. Весь.","kofein","Работа",1.13],
  ["rocket.jpg","Дедлайн через 5 минут. Запуск проекта:","orbita","Космос",0.9],
  ["camera.png","Лицо человека, который открыл фронталку","pixel","Жизнь",1.03],
  ["","— Есть планы?\n— Да.\n— Какие?\n— Отменю.","pause","Жизнь",0.88],
  ["moon.png","Ушёл ненадолго. Геолокация:","luna","Космос",1.18],
  ["chelsea.png","Второй завтрак сам себя не съест","mur","Коты",1.21],
  ["","Тихо работаю.\nГромко сохраняю мемы.","you","Работа",1.05]
].map(([img,caption,author,tag,ratio],id)=>({id,img:img?'media/'+img:'',caption,author,tag,ratio}));
const views = {feed:'Лента',search:'Поиск',saved:'Коллекции',profile:'Мой профиль'};
const topics = ['Все','Коты','Работа','Космос','Жизнь'];
function read(key,fallback){try{return JSON.parse(localStorage.getItem('membox-demo-'+key))??fallback}catch{return fallback}}
function write(key,value){try{localStorage.setItem('membox-demo-'+key,JSON.stringify(value))}catch{}}
const demoSaves=[0,2,3,4,5,7,8];
let saved=new Set(read('grid-saved',[...read('saved',[]),...demoSaves]));
let liked=new Set(read('liked',[]));
let page='feed', topic='Все', timer, layoutFrame;
root.dataset.theme=read('theme',matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
function settings(){
  const dark=root.dataset.theme==='dark';
  $("#theme").innerHTML=icon(dark?'sun':'moon');
  $("#theme").setAttribute('aria-label',dark?'Включить светлую тему':'Включить тёмную тему');
}
function notify(s){clearTimeout(timer);$("#notice").textContent=s;timer=setTimeout(()=>$("#notice").textContent='',1700)}
function layout(){
  cancelAnimationFrame(layoutFrame);
  layoutFrame=requestAnimationFrame(()=>{
    const gap=parseFloat(getComputedStyle(wall).columnGap);
    const cols=innerWidth<=720?2:Math.max(2,Math.floor((wall.clientWidth+gap)/(parseFloat(getComputedStyle(root).getPropertyValue('--min'))+gap)));
    wall.style.setProperty('--cols',cols);
    [...wall.children].forEach(card=>card.style.gridRowEnd='span '+Math.ceil(card.getBoundingClientRect().height+gap));
  });
}
function art(m){
  if(m.img)return '<span class="photo" style="--ratio:'+m.ratio+'"><img src="'+esc(m.img)+'" alt="'+esc(({'media/chelsea.png':'Крупный план кошки','media/coffee.png':'Чашка кофе','media/astronaut.png':'Астронавт в скафандре','media/rocket.jpg':'Ракета на старте','media/camera.png':'Человек с камерой','media/moon.png':'Поверхность Луны'})[m.img]||'Изображение публикации')+'"><span class="caption">'+esc(m.caption)+'</span></span>';
  return '<span class="paper '+(m.id===6?'alt':'')+'" style="--ratio:'+m.ratio+'"><small>@'+esc(m.author)+'</small><strong>'+esc(m.caption)+'</strong></span>';
}
function action(kind,id){
  const on=(kind==='like'?liked:saved).has(id);
  const text=kind==='like'?'Нравится':(on?'Убрать из сохранённого':'Сохранить');
  return '<button data-action="'+kind+'" data-id="'+id+'" aria-label="'+text+'" title="'+text+'" aria-pressed="'+on+'">'+icon(kind)+'</button>';
}
function openDialog(title,body){
  $("#dialogBody").innerHTML='<div class="dialoghead"><h2 id="modalTitle">'+title+'</h2><button class="close" aria-label="Закрыть" data-close>'+icon('close')+'</button></div>'+body;
  dialog.setAttribute('aria-labelledby','modalTitle');dialog.showModal();
}
function createPost(){
  openDialog('Новая публикация','<form id="form"><label>Изображение<input type="file" accept="image/png,image/jpeg,image/webp" required></label><label>Подпись<input name="caption" maxlength="160" required></label><label>Тема<select name="tag">'+topics.slice(1).map(t=>'<option>'+t+'</option>').join('')+'</select></label><small>Публикация появится в этом предпросмотре до перезагрузки страницы.</small><button class="publish">Опубликовать</button></form>');
  $("#form").onsubmit=e=>{
    e.preventDefault();const f=e.currentTarget,file=f.querySelector('[type=file]').files[0];
    if(!file)return;
    data.unshift({id:Date.now(),img:URL.createObjectURL(file),caption:f.elements.caption.value,tag:f.elements.tag.value,author:'you',ratio:1});
    dialog.close();location.hash='profile';route();notify('Опубликовано в предпросмотре');
  };
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-close'))dialog.close();
  else if(b.id==='theme'){root.dataset.theme=root.dataset.theme==='light'?'dark':'light';write('theme',root.dataset.theme);settings()}
  else if(b.id==='create')createPost();
});
dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()}});
window.addEventListener('resize',layout);
$("#create").innerHTML=icon('plus')+'Создать';settings();
