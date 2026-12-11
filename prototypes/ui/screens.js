"use strict";

const screenArea = $("#screen");
const panel = $("#tools");
$("#preview-link").hidden = window.self !== window.top;
$(".skip").addEventListener("click",event=>{event.preventDefault();$("#main").focus()});
const topicPhoto = {Коты:"chelsea.png", Работа:"coffee.png", Космос:"rocket.jpg", Жизнь:"camera.png"};
const seedTags = ["созвон","вкладки","прогулка","утро","дедлайн","фронталка","планы","геолокация","завтрак","работа"];
const descriptions = [
  "Понедельник, первый созвон.", "Мой рабочий браузер к обеду.", "Вышел на пять минут.",
  "Пока не выпью кофе — никаких решений.", "Всё под контролем.", "Фронталка застала врасплох.",
  "Идеальные планы на выходные.", "Смена обстановки.", "Завтрак по расписанию.", "Рабочий режим."
];
data.forEach(m => { m.description = descriptions[m.id]; m.hash = seedTags[m.id]; });
data.push(
  {id:10,img:"media/moon.png",caption:"Уровень социальной батарейки: вне зоны доступа",description:"После рабочей недели.",author:"you",tag:"Космос",hash:"выходные",ratio:1.15},
  {id:11,img:"media/coffee.png",caption:"Здесь могла быть моя продуктивность",description:"Сначала кофе.",author:"you",tag:"Работа",hash:"утро",ratio:0.93}
);
const albums = read("albums", [
  {id:"friends",name:"В чат друзьям",ids:[0,5,8]},
  {id:"space",name:"Где-то в космосе",ids:[2,4,7]},
  {id:"morning",name:"С добрым утром",ids:[3,8]}
]);
const starterLikes = {9:12,10:7,11:18};
const findMeme = id => data.find(m => m.id === Number(id));
const recent = items => [...items].sort((a,b) => b.id-a.id);
const searchLink = value => "#search/" + encodeURIComponent(value);
const authorLink = author => "#profile/" + encodeURIComponent(author);
const storedMembers = ids => ids.filter(id => id <= 11);
function persistAlbums(){
  write("albums",albums.map(a => ({...a,ids:storedMembers(a.ids)})));
}
function plural(n,one,few,many){
  return n+" "+(n%100>=11 && n%100<=14 ? many : n%10===1 ? one : n%10>=2 && n%10<=4 ? few : many);
}
function tally(n){return plural(n,"мем","мема","мемов")}
function heading(title){$("#title").textContent=title;document.title=title+" · MemBox"}
function avatar(name){return '<span class="portrait" aria-hidden="true">'+esc(name.slice(0,2).toUpperCase())+'</span>'}
function tags(m){
  return '<div class="taglinks"><a href="'+searchLink(m.tag)+'">'+esc(m.tag)+'</a>'+
    activeTags(m).map(tag=>'<a href="'+searchLink("#"+tag)+'">#'+esc(tag)+'</a>').join("")+'</div>';
}
function showCards(items,emptyText){
  items=items.filter(publicMeme);
  wall.innerHTML=items.map(m=>'<article class="card"><a class="art" href="#meme/'+m.id+'" aria-label="Открыть мем: '+esc(m.caption)+'">'+art(m)+'</a>'+reportButton(m,true)+'<div class="info"><a class="author" href="'+authorLink(m.author)+'">@'+esc(m.author)+'</a><span class="actions">'+action('like',m.id)+action('saved',m.id)+'</span></div></article>').join("");
  $("#empty").hidden=items.length>0 || !emptyText;
  $("#empty").textContent=emptyText||"";
  layout();
}
function feed(){
  panel.innerHTML='<div class="filters">'+topics.map(t=>'<button data-topic="'+t+'" aria-pressed="'+(t===topic)+'">'+t+'</button>').join("")+'</div>';
  showCards(data.filter(m=>topic==="Все" || m.tag===topic));
}
function searchPage(value){
  panel.innerHTML='<label class="find">'+icon("search")+'<input type="search" id="query" placeholder="Подпись, категория или #хэштег" aria-label="Поиск по подписи, категории или хэштегу"></label>';
  const input=$("#query");
  input.value=value;
  function results(){
    const term=input.value.trim().toLocaleLowerCase("ru");
    if(!term){
      screenArea.innerHTML='<h2 class="section-title">Категории</h2><div class="categories">'+
        Object.entries(topicPhoto).map(([name,img])=>'<a class="category" href="'+searchLink(name)+'"><img alt="" src="media/'+img+'"><span>'+name+'</span><i aria-hidden="true">↗</i></a>').join("")+
        '</div><h2 class="section-title">По хэштегу</h2><div class="taglinks">'+["утро","созвон","дедлайн","выходные"].map(t=>'<a href="'+searchLink("#"+t)+'">#'+t+'</a>').join("")+'</div>';
      showCards([]);return;
    }
    const items=recent(data.filter(publicMeme).filter(m=>{
      const hashes=activeTags(m);
      if(term.startsWith("#"))return hashes.some(tag=>tag.toLocaleLowerCase("ru")===term.slice(1));
      return [m.description??m.caption,m.tag,...hashes].some(s=>s.toLocaleLowerCase("ru").includes(term));
    }));
    screenArea.innerHTML='<div class="section-head"><h2>Результаты</h2><span role="status">'+tally(items.length)+'</span></div>';
    showCards(items,"Совпадений нет. Попробуйте другую подпись, категорию или хэштег.");
  }
  input.oninput=()=>{history.replaceState(null,"",input.value?searchLink(input.value):"#search");results()};
  results();
}
function collections(key){
  const album=albums.find(a=>a.id===key);
  if(key){
    panel.innerHTML='<a class="backlink" href="#saved">← Все коллекции</a>';
    heading(album?.name || (key==="all"?"Все сохранённые":"Коллекция недоступна"));
    const items=data.filter(m=>saved.has(m.id) && (key==="all" || album?.ids.includes(m.id)));
    showCards(recent(items),"В этой коллекции пока нет мемов.");return;
  }
  const groups=[{id:"all",name:"Все сохранённые",ids:[...saved]},...albums];
  panel.innerHTML='<div class="section-head"><span class="private">'+icon("saved")+'Только для вас</span><button class="secondary" data-new-album>+ Новая коллекция</button></div>';
  screenArea.innerHTML='<div class="albums">'+groups.map(group=>{
    const members=group.ids.filter(id=>saved.has(id)).map(findMeme).filter(publicMeme);
    const previews=members.slice(0,3);
    return '<a class="album" href="#saved/'+group.id+'"><div class="covers covers-'+previews.length+'">'+
      (previews.map(m=>m.img?'<img alt="" src="'+esc(m.img)+'">':'<span>'+esc(m.caption)+'</span>').join("")||icon("saved"))+
      '</div><div class="album-info"><h2>'+esc(group.name)+'</h2><small>'+tally(members.length)+'</small></div></a>';
  }).join("")+'</div>';
}
function profile(user){
  const owner=user==="you";
  heading(owner?"Мой профиль":"Профиль автора");
  const items=recent(data.filter(m=>m.author===user && publicMeme(m)));
  panel.innerHTML='<div class="profile-head">'+avatar(user)+'<div><h2>@'+esc(user)+'</h2><span>'+plural(items.length,"публикация","публикации","публикаций")+'</span></div>'+
    (owner?'<a class="secondary" href="#saved">'+icon("saved")+'Мои коллекции</a>':'')+'</div>';
  screenArea.innerHTML='<h2 class="section-title">Публикации</h2>';
  showCards(items,"Здесь пока нет публикаций.");
}
function detail(id){
  const m=findMeme(id);
  heading("Просмотр мема");
  panel.innerHTML='<a class="backlink" href="#feed">← В ленту</a>';
  if(!publicMeme(m)){showCards([],"Публикация недоступна");return}
  const owner=m.author==="you";
  screenArea.innerHTML='<article class="detail"><div class="canvas"><div class="art">'+art(m)+'</div></div><div class="details">'+
    '<a class="byline" href="'+authorLink(m.author)+'">'+avatar(m.author)+'<b>@'+esc(m.author)+'</b></a>'+
    '<h2>'+esc(m.description??m.caption)+'</h2>'+tags(m)+
    '<div class="detail-actions"><span class="actions">'+action("like",m.id)+(owner?'<span class="count">'+((starterLikes[id]||0)+Number(liked.has(m.id)))+'</span>':'')+'</span>'+
    '<button class="save-main" data-action="saved" data-id="'+m.id+'" aria-pressed="'+saved.has(m.id)+'">'+icon("saved")+(saved.has(m.id)?"Сохранено":"Сохранить")+'</button></div>'+
    (saved.has(m.id)?'<button class="text-btn" data-organize="'+m.id+'">Выбрать коллекции</button>':'')+
    '<button class="secondary" data-share>Поделиться ссылкой</button>'+
    reportButton(m)+
    (owner?'<button class="text-btn" data-edit="'+m.id+'">Изменить подпись</button>':'')+'</div></article>';
}
function route(){
  const [name,raw=""]=location.hash.slice(1).split("/");
  let key;try{key=decodeURIComponent(raw)}catch{key=""}
  page=name==="meme" || name==="moderation" || Object.hasOwn(views,name)?name:"feed";
  const previewURL=new URL("preview.html",location.href);
  previewURL.searchParams.set("screen",name ? location.hash.slice(1) : page);
  $("#preview-link").href=previewURL.href;
  heading(views[page]||"Просмотр мема");
  $("#navigation").innerHTML=Object.entries(views).map(([k,label])=>'<a href="#'+k+'" '+(page===k?'aria-current="page"':'')+'>'+icon(k)+'<span class="navlabel">'+label+'</span></a>').join("");
  panel.innerHTML="";screenArea.innerHTML="";showCards([]);
  $("#create").hidden=page!=="feed" && !(page==="profile" && (!key || key==="you"));
  if(page==="search")searchPage(key);
  else if(page==="saved")collections(key);
  else if(page==="profile")profile(key||"you");
  else if(page==="meme")detail(key||"invalid");
  else if(page==="moderation")moderationPage();
  else feed();
}
function organize(id){
  openDialog("Выбрать коллекции",'<div class="album-options">'+albums.map(a=>'<label><input type="checkbox" data-member="'+a.id+'" '+(a.ids.includes(id)?"checked":"")+'>'+esc(a.name)+'</label>').join("")+'</div><button class="secondary" data-new-album>+ Новая коллекция</button> <button class="publish" data-close>Готово</button>');
  $("#dialogBody").onchange=e=>{
    const album=albums.find(a=>a.id===e.target.dataset.member);
    if(!album)return;
    album.ids=album.ids.filter(x=>x!==id);
    if(e.target.checked)album.ids.push(id);
    persistAlbums();
  };
}
function albumForm(){
  const meme=page==="meme"?findMeme(location.hash.split("/")[1]):null;
  if(dialog.open)dialog.close();
  openDialog("Новая коллекция",'<form><label>Название<input name="name" required maxlength="45" autofocus></label><button class="publish">Создать</button></form>');
  $("#dialogBody form").onsubmit=e=>{
    e.preventDefault();const input=e.target.elements.name,name=input.value.trim();
    if(!name){input.value="";input.reportValidity();return}
    const album={id:"c"+Date.now(),name,ids:meme?[meme.id]:[]};
    albums.push(album);persistAlbums();dialog.close();route();notify("Коллекция создана");
  };
}
document.addEventListener("click",async e=>{
  const b=e.target.closest("button");if(!b)return;
  if(b.dataset.topic){topic=b.dataset.topic;feed();return}
  if(b.hasAttribute("data-new-album")){albumForm();return}
  if(b.dataset.organize){organize(Number(b.dataset.organize));return}
  if(b.dataset.edit){
    const m=findMeme(b.dataset.edit);
    if(m?.author!=="you")return;
    openDialog("Изменить подпись",'<form><label>Подпись<input name="caption" maxlength="160" value="'+esc(m.description??m.caption)+'"></label><button class="publish">Сохранить</button></form>');
    $("#dialogBody form").onsubmit=event=>{event.preventDefault();m.description=event.target.elements.caption.value.trim();dialog.close();route()};
    return;
  }
  if(b.hasAttribute("data-share")){
    const url=location.href;
    try{
      if(matchMedia("(max-width:720px)").matches && navigator.share)await navigator.share({url});
      else {await navigator.clipboard.writeText(url);notify("Ссылка скопирована")}
    }catch(error){if(error.name!=="AbortError")openDialog("Ссылка на мем",'<label>Скопируйте адрес<input class="copy-url" readonly value="'+esc(url)+'"></label>')}
    return;
  }
  if(!b.dataset.action)return;
  const id=Number(b.dataset.id),kind=b.dataset.action,set=kind==="like"?liked:saved;
  if(set.has(id))set.delete(id);else set.add(id);
  if(kind==="saved" && !saved.has(id)){albums.forEach(a=>a.ids=a.ids.filter(x=>x!==id));persistAlbums()}
  write(kind==="saved"?"grid-saved":kind,storedMembers([...set]));
  const selector='[data-action="'+kind+'"][data-id="'+id+'"]';
  route();document.querySelector(selector)?.focus({preventScroll:true});
  if(kind==="saved")notify(saved.has(id)?"Мем сохранён":"Убрано из сохранённого");
});
window.addEventListener("hashchange",()=>{route();window.scrollTo(0,0);$("#main").focus({preventScroll:true})});
route();document.fonts.ready.then(layout);
