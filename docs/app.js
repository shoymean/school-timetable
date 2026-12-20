const API="./schedule.json";
let payload=null,selected=0,weekIndex=0,displayedWeekStart=null,loadSequence=0,activeLoadController=null,userSelectedDay=false,lastEkaterinburgDate=null;
const $=id=>document.getElementById(id);
const esc=s=>String(s??"-").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const SUBJECTS={
 "стат":"Вероятность и статистика","верстат":"Вероятность и статистика","вероятностьистатистика":"Вероятность и статистика",
 "рмг":"Россия — мои горизонты","россиямоигоризонты":"Россия — мои горизонты",
 "ров":"Разговоры о важном","разговорыоважном":"Разговоры о важном",
 "рус":"Русский язык","русяз":"Русский язык","русский":"Русский язык","русскийязык":"Русский язык",
 "лит":"Литература","литература":"Литература","литчтение":"Литературное чтение",
 "алг":"Алгебра","алгебра":"Алгебра","геом":"Геометрия","геометрия":"Геометрия",
 "мат":"Математика","матем":"Математика","математика":"Математика",
 "физ":"Физика","физика":"Физика","хим":"Химия","химия":"Химия",
 "общ":"Обществознание","обществознание":"Обществознание",
 "биол":"Биология","биология":"Биология","ист":"История","история":"История",
 "геог":"География","география":"География",
 "иняз":"Иностранный язык","иностр":"Иностранный язык","иностранныйязык":"Иностранный язык",
 "англ":"Английский язык","английскийязык":"Английский язык",
 "инф":"Информатика","информатика":"Информатика",
 "изо":"Изобразительное искусство","ии":"Изобразительное искусство","изобразительноеискусство":"Изобразительное искусство",
 "муз":"Музыка","музыка":"Музыка",
 "труд":"Труд (технология)","технология":"Труд (технология)","трудтехнология":"Труд (технология)","техн":"Труд (технология)",
 "фра":"Физическая культура","физра":"Физическая культура","физк":"Физическая культура","физкультура":"Физическая культура","физическаякультура":"Физическая культура",
 "клч":"Классный час","классныйчас":"Классный час",
 "обзр":"Основы безопасности и защиты Родины","основыбезопасностиизащитыродины":"Основы безопасности и защиты Родины",
 "обж":"Основы безопасности жизнедеятельности","основыбезопасностижизнедеятельности":"Основы безопасности жизнедеятельности",
 "орксе":"Основы религиозных культур и светской этики",
 "однкнр":"Основы духовно-нравственной культуры народов России",
 "окрмир":"Окружающий мир","окружающиймир":"Окружающий мир",
 "роднойязык":"Родной язык","роднаялитература":"Родная литература",
 "индивидуальныйпроект":"Индивидуальный проект","проект":"Индивидуальный проект",
 "черч":"Черчение","черчение":"Черчение","экология":"Экология",
 "историяродногокрая":"История и культура родного края",
 "профильныйтруд":"Профильный труд","основысоцжизни":"Основы социальной жизни"
};
const normalizeSubjectKey=value=>String(value??"").toLocaleLowerCase("ru-RU").replace(/ё/g,"е").replace(/[^a-zа-я0-9]/gi,"");
const LEGACY_GENDER_NOTE_RE=/\s*\((мальч(?:ики)?|дев(?:очки)?)\.?\)\s*$/i;
const fullName=s=>String(s??"").split(/\s*\/\s*/).map(part=>{
 const clean=part.replace(LEGACY_GENDER_NOTE_RE,"").trim();
 return SUBJECTS[normalizeSubjectKey(clean)]||clean;
}).join(" / ");
const lessonNotes=lesson=>{
 const explicit=Array.isArray(lesson?.notes)?lesson.notes.filter(note=>typeof note==="string"&&note.trim()):[];
 const legacy=String(lesson?.subject??"").split(/\s*\/\s*/).map(part=>{
  const match=part.match(LEGACY_GENDER_NOTE_RE);
  return match?(match[1].toLowerCase().startsWith("м")?"Для мальчиков":"Для девочек"):null;
 }).filter(Boolean);
 return [...new Set([...explicit,...legacy])];
};
const rules=new Intl.PluralRules("ru");
const plural=(n,[one,few,many])=>({one,few,many}[rules.select(n)]||many);
const formatCount=(n,forms)=>`${n} ${plural(n,forms)}`;
function todayEkaterinburg(){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Yekaterinburg",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
 const part=type=>parts.find(item=>item.type===type)?.value||"00";
 return part("year")+"-"+part("month")+"-"+part("day");
}
function isWeekendDay(day){
 if(typeof day?.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(day.date)){
  const weekday=new Date(day.date+"T00:00:00Z").getUTCDay();
  return weekday===0||weekday===6;
 }
 return ["Суббота","Воскресенье"].includes(day?.weekday);
}
function preferredDayIndex(days,today){
 const exact=days.findIndex(day=>day.date===today&&!isWeekendDay(day));
 if(exact>=0)return exact;
 const dated=days.map((day,index)=>({index,date:day.date,day}))
  .filter(item=>typeof item.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(item.date)&&!isWeekendDay(item.day));
 const upcoming=dated.filter(item=>item.date>=today).sort((a,b)=>a.date.localeCompare(b.date))[0];
 if(upcoming)return upcoming.index;
 const previous=dated.sort((a,b)=>b.date.localeCompare(a.date))[0];
 const firstSchoolDay=days.findIndex(day=>!isWeekendDay(day));
 return previous?.index??(firstSchoolDay>=0?firstSchoolDay:0);
}
function selectDay(index){selected=index;displayedWeekStart=weekStart(payload?.days?.[index]?.date);userSelectedDay=true;render()}
function validPayload(data){
 if(!data||typeof data!=="object"||data.class!=="9Г"||
    !["ok","stale","unavailable"].includes(data.status)||!Array.isArray(data.days))return false;
 if(data.status!=="unavailable"&&(!data.days.length||!Number.isFinite(Date.parse(data.updatedAt||""))))return false;
 return data.days.every(day=>{
  if(!day||typeof day!=="object"||!Array.isArray(day.lessons))return false;
  if(day.date!==null&&day.date!==undefined&&!/^\d{4}-\d{2}-\d{2}$/.test(day.date))return false;
  return day.lessons.every(lesson=>lesson&&Number.isInteger(lesson.number)&&lesson.number>=0&&
   typeof lesson.subject==="string"&&lesson.subject.trim().length>0&&
   (lesson.notes===undefined||(Array.isArray(lesson.notes)&&lesson.notes.every(note=>typeof note==="string"&&note.trim().length>0)))&&
   ["start","end"].every(key=>lesson[key]===null||lesson[key]===undefined||/^\d{2}:\d{2}$/.test(lesson[key]))&&
   (lesson.room===null||lesson.room===undefined||typeof lesson.room==="string"));
 });
}
function fmtCompactDate(s){
 if(!s)return "-";
 const d=new Date(s+"T12:00:00Z");
 if(Number.isNaN(d.getTime()))return "-";
 return new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",timeZone:"UTC"}).format(d);
}
function fmtFullDate(s){
 if(!s)return "Дата не указана";
 const d=new Date(s+"T12:00:00Z");
 if(Number.isNaN(d.getTime()))return "Дата не указана";
 const value=new Intl.DateTimeFormat("ru-RU",{weekday:"long",day:"numeric",month:"long",timeZone:"UTC"}).format(d);
 return value.charAt(0).toLocaleUpperCase("ru-RU")+value.slice(1);
}
function weekStart(dateString){
 const d=new Date(dateString+"T00:00:00Z");
 if(Number.isNaN(d.getTime()))return null;
 d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
 return d.toISOString().slice(0,10);
}
function availableWeeks(){
 return [...new Set((payload?.days||[]).filter(day=>!isWeekendDay(day)).map(day=>weekStart(day.date)).filter(Boolean))].sort();
}
function adjacentAvailableWeek(weeks,current,direction){
 const index=weeks.indexOf(current),target=index+direction;
 return index<0||target<0||target>=weeks.length?null:weeks[target];
}
function renderCalendar(){
 const nav=$("days"),weeks=availableWeeks();
 nav.innerHTML="";
 if(!weeks.length){$("week-label").textContent="Календарь недели";$("week-hint").textContent="Даты пока недоступны";$("week-prev").disabled=true;$("week-next").disabled=true;return}
 const selectedWeek=weekStart(payload.days[selected]?.date)||weeks[0];
 if(!displayedWeekStart||!weeks.includes(displayedWeekStart))displayedWeekStart=selectedWeek;
 const start=displayedWeekStart,startDate=new Date(start+"T00:00:00Z");
 const currentWeekIndex=weeks.indexOf(start);
 const endDate=new Date(startDate);endDate.setUTCDate(endDate.getUTCDate()+4);
 const fmt=d=>new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",timeZone:"UTC"}).format(d);
 $("week-label").textContent=fmt(startDate)+" - "+fmt(endDate);
 const daysInWeek=payload.days.filter(day=>weekStart(day.date)===start&&!isWeekendDay(day)).length;
 $("week-hint").textContent=daysInWeek
  ?formatCount(daysInWeek,["день с расписанием","дня с расписанием","дней с расписанием"])+" · доступны только опубликованные даты"
  :"На эту неделю расписание ещё не опубликовано";
 $("week-prev").disabled=currentWeekIndex<=0;
 $("week-next").disabled=currentWeekIndex<0||currentWeekIndex>=weeks.length-1;
 $("week-prev").onclick=()=>{const target=adjacentAvailableWeek(weeks,start,-1);if(target){displayedWeekStart=target;render()}};
 $("week-next").onclick=()=>{const target=adjacentAvailableWeek(weeks,start,1);if(target){displayedWeekStart=target;render()}};
 for(let i=0;i<5;i++){
  const date=new Date(startDate);date.setUTCDate(date.getUTCDate()+i);
  const iso=date.toISOString().slice(0,10),index=payload.days.findIndex(day=>day.date===iso);
  const b=document.createElement("button");
  b.type="button";b.disabled=index<0;b.className=(index===selected?"active ":"")+(iso===todayEkaterinburg()?"today":"");
  const shortNames=["Пн.","Вт.","Ср.","Чт.","Пт."];
  b.innerHTML='<span class="daynav-name">'+shortNames[i]+'</span><small>'+esc(fmtCompactDate(iso))+'</small>';
  b.setAttribute("aria-pressed",String(index===selected));
  if(index>=0)b.onclick=()=>selectDay(index);
  nav.append(b);
 }
}
function render(){
 const nav=$("days"),box=$("schedule");nav.innerHTML="";
 if(!payload||!["ok","stale"].includes(payload.status)||!payload.days?.length){
  box.innerHTML='<div class="empty">'+esc(payload?.message||"Расписание пока недоступно.")+'</div>';renderCalendar();return;
 }
 renderCalendar();
 const weekDays=payload.days.map((item,index)=>({item,index})).filter(entry=>weekStart(entry.item.date)===displayedWeekStart&&!isWeekendDay(entry.item));
 if(!weekDays.length){
  box.innerHTML='<div class="empty">На эту неделю расписание ещё не опубликовано.</div>';
  return;
 }
 const dayEntry=weekDays.find(entry=>entry.index===selected)||weekDays[0];
 selected=dayEntry.index;
 const day=dayEntry.item,lessons=day.lessons||[];
 const isWeekend=day.isSchoolDay===false||["Суббота","Воскресенье"].includes(day.weekday);
 let html='<div class="day-summary"><div><div class="day-date">'+esc(day.date?fmtFullDate(day.date):(day.weekday||"День не указан"))+'</div><div class="day-title">'+(isWeekend?"Выходной":"Занятия")+'</div></div><div class="lesson-count">'+(lessons.length?formatCount(lessons.length,["урок","урока","уроков"]):"НЕТ УРОКОВ")+'</div></div>';
 const notices=[];
 if(payload.status==="stale")notices.push(payload.message||"Показано последнее успешное расписание.");
 if(Array.isArray(payload.warnings))notices.push(...payload.warnings);
 if(Array.isArray(day.warnings))notices.push(...day.warnings);
 if(day.date&&day.date<todayEkaterinburg())notices.push("В источнике указана прошедшая дата расписания.");
 [...new Set(notices)].forEach(note=>html+='<div class="notice">'+esc(note)+'</div>');
 if(lessons.length){
  html+='<div class="table-head"><span>УРОК</span><span>ДИСЦИПЛИНА</span><span>НАЧАЛО / КОНЕЦ</span><span>КАБИНЕТ</span></div><div class="lesson-list">'+lessons.map((l,i)=>{
   const time=isWeekend?"":(l.start&&l.end?esc(l.start)+" - "+esc(l.end):"Время не указано");
   const notes=lessonNotes(l);
   const noteMarkup=notes.length?'<span class="subject-note">'+notes.map(esc).join(" · ")+'</span>':"";
   return '<article class="lesson" data-lesson-index="'+i+'" data-start="'+esc(l.start||"")+'" data-end="'+esc(l.end||"")+'"><span class="lesson-no">'+esc(String(l.number).padStart(2,"0"))+'</span><span class="subject-wrap"><span class="subject">'+esc(fullName(l.subject))+'</span>'+noteMarkup+'</span><span class="time">'+(time||"-")+'</span><span class="room"><span class="room-label">Кабинет</span><span class="room-value">'+esc(typeof l.room==="string"&&l.room.trim()?l.room.trim():"-")+'</span></span></article>';
  }).join("")+'</div>';
 }else html+='<div class="empty">На выбранный день занятий нет.</div>';
 box.innerHTML=html;
 animateScheduleContent();
 updateCurrentLesson();
 updateDashboardWidgets();
}
async function load(){
 const requestId=++loadSequence;
 if(activeLoadController)activeLoadController.abort();
 const controller=new AbortController();
 activeLoadController=controller;
 $("status").textContent="ОБНОВЛЯЕМ ДАННЫЕ…";
 $("status").classList.remove("ok");
 try{
  const r=await fetch(API+"?v="+Date.now(),{cache:"no-store",signal:controller.signal});
  if(!r.ok)throw Error("HTTP "+r.status);
  const next=await r.json();
  if(requestId!==loadSequence)return;
  if(!validPayload(next))throw Error("Некорректная структура расписания");
  const previousSelectedDate=payload?.days?.[selected]?.date;
  payload=next;
  const today=todayEkaterinburg();
  const dateChanged=lastEkaterinburgDate!==today;
  if(dateChanged)lastEkaterinburgDate=today;
  if(!userSelectedDay){
   selected=preferredDayIndex(payload.days,today);
   if(dateChanged||!displayedWeekStart)displayedWeekStart=weekStart(payload.days[selected]?.date);
  }
  else{
   const retained=payload.days.findIndex(day=>day.date===previousSelectedDate);
   if(retained>=0&&!isWeekendDay(payload.days[retained]))selected=retained;
   else{userSelectedDay=false;selected=preferredDayIndex(payload.days,today)}
  }
  render();
  const source=r.headers.get("X-Schedule-Source");
  if(source==="offline-cache")$("status").textContent="НЕТ СЕТИ · ПОКАЗАНА СОХРАНЁННАЯ ВЕРСИЯ";
  else if(payload.status==="stale")$("status").textContent=payload.message||"ПОКАЗАНА ПОСЛЕДНЯЯ УСПЕШНАЯ ВЕРСИЯ";
  else if(payload.status==="unavailable")$("status").textContent=payload.message||"ДАННЫЕ ВРЕМЕННО НЕДОСТУПНЫ";
  else{
   const updated=payload.updatedAt?new Date(payload.updatedAt):null;
   const stamp=updated&&!Number.isNaN(updated.getTime())?updated.toLocaleString("ru-RU",{timeZone:"Asia/Yekaterinburg"}):null;
   $("status").textContent=stamp?"ОБНОВЛЕНО · "+stamp:"РАСПИСАНИЕ ЗАГРУЖЕНО";
   $("status").classList.add("ok");
  }
 }catch(e){
  if(controller.signal.aborted||requestId!==loadSequence)return;
  $("status").textContent="НЕ УДАЛОСЬ ЗАГРУЗИТЬ ДАННЫЕ";
  if(!payload)$("schedule").innerHTML='<div class="empty">Не получилось получить расписание. Проверьте интернет-соединение и обновите страницу.</div>';
 }finally{
  if(activeLoadController===controller)activeLoadController=null;
 }
}
function syncEkaterinburgDate(){
 const today=todayEkaterinburg();
 if(lastEkaterinburgDate===today)return false;
 lastEkaterinburgDate=today;
 if(!userSelectedDay&&payload?.days?.length){
  selected=preferredDayIndex(payload.days,today);
  displayedWeekStart=weekStart(payload.days[selected]?.date);
  render();
 }
 load();
 return true;
}
function timeToMinutes(value){
 const match=String(value||"").match(/^(\d{1,2}):(\d{2})$/);
 if(!match)return null;
 const hours=Number(match[1]),minutes=Number(match[2]);
 return hours<=23&&minutes<=59?hours*60+minutes:null;
}
function ekaterinburgClock(){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Yekaterinburg",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date());
 return timeToMinutes((parts.find(part=>part.type==="hour")?.value||"00")+":"+(parts.find(part=>part.type==="minute")?.value||"00"));
}
function formatRemainingMinutes(minutes){
 if(!Number.isFinite(minutes)||minutes<0)return "-";
 if(minutes===0)return "Сейчас";
 const hours=Math.floor(minutes/60),rest=minutes%60;
 if(hours===0)return rest+" мин";
 return rest===0?hours+" ч":hours+" ч "+String(rest).padStart(2,"0")+" мин";
}
function getLessonState(day,now){
 const lessons=(day?.lessons||[]).map(lesson=>({
  lesson,
  start:timeToMinutes(lesson.start),
  end:timeToMinutes(lesson.end)
 })).sort((a,b)=>(a.start??Infinity)-(b.start??Infinity));
 const active=lessons.filter(item=>item.start!==null&&item.end!==null&&item.start<=now&&now<item.end)
  .sort((a,b)=>b.start-a.start)[0]||null;
 const next=lessons.find(item=>item.start!==null&&item.start>now)||null;
 const previous=!active&&next?lessons
  .filter(item=>item.end!==null&&item.end<=now&&item.start!==null&&item.start<next.start)
  .sort((a,b)=>b.end-a.end)[0]||null:null;
 const breakInProgress=!!(!active&&previous&&next&&previous.end<=now&&now<next.start);
 const cafeteriaAfterIndex={"Понедельник":1,"Вторник":1,"Четверг":1,"Среда":2,"Пятница":2};
 const targetIndex=cafeteriaAfterIndex[day?.weekday];
 const cafeteria=breakInProgress&&targetIndex!==undefined&&lessons.indexOf(previous)===targetIndex?previous:null;
 return {lessons,active,next,previous,cafeteria,breakInProgress};
}
function updateDashboardWidgets(){
 const today=todayEkaterinburg();
 const day=payload?.days?.find(item=>item.date===today);
 const now=ekaterinburgClock();
 const state=getLessonState(day,now);
 const {lessons,active,next}=state;
 const currentValue=$("widget-current-value"),currentRoom=$("widget-current-room");
 const nextValue=$("widget-next-value"),nextRoom=$("widget-next-room");
 const roomText=lesson=>typeof lesson?.room==="string"&&lesson.room.trim()?lesson.room.trim():"-";
 const setLesson=(valueEl,roomEl,item,emptyText)=>{
  if(valueEl)valueEl.textContent=item?fullName(item.lesson.subject):emptyText;
  if(roomEl)roomEl.textContent=item?"Каб. "+roomText(item.lesson):"-";
 };
 if(!day){
  setLesson(currentValue,currentRoom,null,"Нет данных");
  setLesson(nextValue,nextRoom,null,"Нет данных");
 }else{
  if(active)setLesson(currentValue,currentRoom,active,"Сейчас нет урока");
  else if(state.cafeteria){
   if(currentValue)currentValue.textContent="Столовая";
   if(currentRoom)currentRoom.textContent="-";
  }else if(state.breakInProgress){
   if(currentValue)currentValue.textContent="Перемена идет";
   if(currentRoom)currentRoom.textContent="-";
  }else setLesson(currentValue,currentRoom,null,"Сейчас нет урока");
  setLesson(nextValue,nextRoom,next,lessons.length?"Больше нет":"Сегодня уроков нет");
 }
 updateLessonTimer(day,now,state);
}
function updateLessonTimer(day,now,state=getLessonState(day,now)){
 const endValue=$("widget-timer-end"),nextValue=$("widget-timer-next");
 if(!endValue||!nextValue)return;
 if(!day){endValue.textContent="Нет данных";nextValue.textContent="Нет данных";return}
 const {active,next}=state;
 if(active&&active.end!==null)endValue.textContent=formatRemainingMinutes(active.end-now);
 else endValue.textContent="Нет активного урока";
 if(next&&next.start!==null)nextValue.textContent=formatRemainingMinutes(next.start-now);
 else nextValue.textContent="Больше нет уроков";
}
function updateCurrentLesson(){
 if(syncEkaterinburgDate())return;
 const today=todayEkaterinburg(),now=ekaterinburgClock();
 const day=payload?.days?.[selected],lessons=day?.lessons||[];
 const lastEnd=Math.max(-1,...lessons.map(lesson=>timeToMinutes(lesson.end)).filter(value=>value!==null));
 const schoolDayIsOver=lastEnd>=0&&now>=lastEnd;
 if(!userSelectedDay&&day?.date===today&&schoolDayIsOver){
  const next=payload.days.map((item,index)=>({item,index}))
   .filter(entry=>typeof entry.item.date==="string"&&entry.item.date>today&&!isWeekendDay(entry.item))
   .sort((a,b)=>a.item.date.localeCompare(b.item.date))[0];
  if(next&&next.index!==selected){
   selected=next.index;
   displayedWeekStart=weekStart(next.item.date);
   render();
   return;
  }
 }
 const state=getLessonState(day,now);
 const canMarkToday=!!day&&day.date===today&&!schoolDayIsOver;
 const nextLessonIndex=state.next?day.lessons.indexOf(state.next.lesson):-1;
 document.querySelectorAll("#schedule .lesson").forEach(el=>{
  const start=timeToMinutes(el.dataset.start),end=timeToMinutes(el.dataset.end);
  const active=canMarkToday&&start!==null&&end!==null&&now>=start&&now<end;
  const upcoming=canMarkToday&&!active&&Number(el.dataset.lessonIndex)===nextLessonIndex;
  el.classList.toggle("current",!!active);
  el.classList.toggle("next",!!upcoming);
  const wrap=el.querySelector(".subject-wrap");
  let currentBadge=wrap?.querySelector(".current-badge");
  let nextBadge=wrap?.querySelector(".next-badge");
  if(active&&!currentBadge){currentBadge=document.createElement("span");currentBadge.className="current-badge";currentBadge.textContent="СЕЙЧАС";wrap.append(currentBadge)}
  if(!active&&currentBadge)currentBadge.remove();
  if(upcoming&&!nextBadge){nextBadge=document.createElement("span");nextBadge.className="next-badge";nextBadge.textContent="СЛЕДУЮЩИЙ";wrap.append(nextBadge)}
  if(!upcoming&&nextBadge)nextBadge.remove();
 });
 updateDashboardWidgets();
}
function activateDashboardWidgets(){
 ["widget-next","widget-timer"].forEach(id=>{
  const button=$(id);
  if(button)button.addEventListener("click",()=>{
   const today=todayEkaterinburg();
   if(payload?.days?.length){
    const todayIndex=payload.days.findIndex(day=>day.date===today&&!isWeekendDay(day));
    selectDay(todayIndex>=0?todayIndex:preferredDayIndex(payload.days,today));
   }
   $("schedule-section").scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});
  });
 });
}
function animateScheduleContent(){
 if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
 const box=$("schedule");
 box.querySelectorAll(".day-summary,.notice,.table-head,.empty").forEach((el,i)=>{
  el.classList.add("day-enter");
  el.style.animationDelay=(i*45)+"ms";
 });
 box.querySelectorAll(".lesson").forEach((el,i)=>{
  el.classList.add("day-enter");
  el.style.setProperty("--lesson-delay",(i*55)+"ms");
 });
}
function initMotion(){
 const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
 const revealTargets=document.querySelectorAll(".metrics,.section-head,.schedule-panel,.statusline,.footer");
 revealTargets.forEach((el,i)=>{
  el.classList.add("reveal-on-scroll");
  el.style.setProperty("--reveal-delay",(i%2)*90+"ms");
 });
 if(!reduced&&"IntersectionObserver"in window){
  const observer=new IntersectionObserver(entries=>{
   entries.forEach(entry=>{
    if(entry.isIntersecting){
     entry.target.classList.add("is-visible");
     observer.unobserve(entry.target);
    }
   });
  },{threshold:.12,rootMargin:"0px 0px -45px 0px"});
  revealTargets.forEach(el=>observer.observe(el));
 }else revealTargets.forEach(el=>el.classList.add("is-visible"));
 let ticking=false;
 const updateProgress=()=>{
  const max=document.documentElement.scrollHeight-window.innerHeight;
  const value=max>0?Math.min(1,Math.max(0,window.scrollY/max)):0;
  document.documentElement.style.setProperty("--scroll-progress",value);
  ticking=false;
 };
 if(!reduced){
  window.addEventListener("scroll",()=>{
   if(!ticking){window.requestAnimationFrame(updateProgress);ticking=true}
  },{passive:true});
  updateProgress();
 }
}
initMotion();
activateDashboardWidgets();
updateDashboardWidgets();
document.querySelectorAll('a[href="#schedule-section"]').forEach(link=>link.addEventListener("click",event=>{
 event.preventDefault();
 const target=$("schedule-section");
 target.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});
 history.replaceState(null,"","#schedule-section");
}));
setInterval(updateCurrentLesson,30*1000);
document.addEventListener("visibilitychange",()=>{
 if(document.visibilityState==="visible")updateCurrentLesson();
});
window.addEventListener("online",()=>load());
load();
if("serviceWorker"in navigator){
 navigator.serviceWorker.register("./sw.js",{updateViaCache:"none"}).then(reg=>reg.update()).catch(()=>{});
}
