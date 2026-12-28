import { judge, whyNotApplied } from './v0.1.5/judge.js';
import { formatDelivery, formatWhy } from './v0.1.5/format.js';
const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
let lang = params.get('lang') === 'ko' ? 'ko' : 'en';
let mode = params.get('case') === 'retry' ? 1 : 0;
let pos = mode === 0 ? 2 : 0;
let events = [];

const messages = {
 en:{
  // Read the English labels once, before replacing them for Korean visitors.
  ...Object.fromEntries([...document.querySelectorAll('[data-i]')].map(el=>[el.dataset.i,el.textContent])),
  recap:'This earlier recording shows the same two cases. Session 2 skips its inbox and calls checkpoint. Session 3 reads the request and reports handling it. In the second case, a missing receipt prompts a retry on reconnect. The receiving node discards the duplicate. The agent reads one item.',
  linkChecks:'Frame order in this recording',
  copied:'Copied',selected:'Selected for copying',unavailable:'The replay could not load. Try reloading this page.',
  previous:'Previous event', step:'STEP',link:'LINK',linkUp:'OPEN',linkDown:'DOWN',
  sent:'Sent',arrived:'Arrived',read:'Read',applied:'Applied', times:'attempts', noAck:'unconfirmed', logged:'recorded', again:'Try the other case',
  title:['Delivered.','Still unread.','Sent twice.','Read once.'],
  reasons:{'awaiting-arrival':'No arrival receipt yet','arrived-awaiting-read':'Stored on the receiver','unread-at-checkpoint':'Unread at checkpoint','read-awaiting-outcome':'Waiting for a decision','applied':'Agent reported apply'},
  missing:'Session 2 never opened its inbox',dup:'1 duplicate discarded',readLater:'Session 3 opened its inbox',recovered:'Recovered in session 3',earlier:'Receipt from busan',waiting:'No evidence of loss',start:'Waiting for busan',
  cases:[
   [
    [15,'Send a change','Seoul asks Busan to add an API header. The sender has a local record of sending the message. What happened on the other end?','See the receipt'],
    [16,'Busan stores the request','Busan’s node confirms arrival. Its agent hasn’t opened the inbox yet. Waiting alone doesn’t establish a failure.','Check session 2'],
    [18,'Session 2 missed the request','Busan’s node stored the message. The agent restarted, skipped its inbox and called checkpoint. Now there’s evidence of a missed handoff.','Open inbox in session 3'],
    [22,'Session 3 picks it up','The new session calls inbox. The sender sees a read receipt. The request is pending until the agent reports an outcome.','Record apply'],
    [24,'The agent reports it handled','Busan calls apply once. The verdict changes to pass. Inspect the CLI output below to see the earlier missed checkpoint in the history.','']
   ],
   [
    [30,'A receipt goes missing','The demo deliberately drops Busan’s receipts. Seoul has sent a message but can’t tell whether it arrived. The status stays pending.','Reconnect'],
    [34,'A second send on a new link','Busan restarts. The nodes reconnect over WebRTC. Without an arrival receipt, Seoul sends the very same message ID again.','Check for duplicates'],
    [36,'Two sends, one stored copy','Busan replays the first arrival receipt and flags the second delivery as a duplicate. A single message is waiting for its agent.','Open the inbox'],
    [39,'One message to handle','Session 4 calls inbox. Even after the replay and the duplicate delivery, only one item appears in the inbox.','Record apply'],
    [41,'One reported outcome','Two sends, one duplicate discarded, one read and one apply receipt. This trace tells us what the agent recorded.','']
   ]
  ]
 },
 ko:{
  developer:'신식자동업',
  article:'확인 기록 한 줄이 판정을 바꾸는 이유',
  codex:'Codex 앱 서버로 요청 전달 테스트하기',
  wsl:'한 번 보낸 요청을 WSL에서 두 번 읽은 이유',
  watch:'23초 영상으로 두 사례 보기',
  recap:'같은 두 사례를 이전 버전으로 촬영한 영상입니다. 세션 2가 받은편지함을 열지 않고 checkpoint를 호출합니다. 세션 3에서 요청을 읽고 처리를 보고합니다. 두 번째 사례에서는 영수증이 오지 않아 재연결 후 같은 메시지를 다시 보냅니다. 부산 노드가 중복을 걸러 에이전트는 한 건만 읽습니다.',
  star:'GitHub 스타',kicker:'에이전트 메시지 재생',
  lead:'Crowstamp은 MCP와 WebRTC로 에이전트끼리 주고받는 요청을 추적합니다. 영수증을 따라 요청이 어디서 멈췄는지 확인해 보세요.',
  jump:'0.1.5 직접 실행하기',
  inbox:'놓친 요청',lost:'사라진 영수증',reset:'처음부터',receipt:'전달 영수증',finding:'판정 근거',inspect:'MCP와 CLI 출력 보기',
  calc:'Windows PC에서 실행한 기록 중 선택한 단계까지를 0.1.5의 판정 함수와 CLI 출력 함수에 넣어 계산합니다. 메시지 본문과 실제 노드 ID는 제외했습니다.',
  trace:'실행 기록 보기',judge:'판정 코드 보기',try:'내 컴퓨터에서 데모 실행하기',
  scope:'이 화면에서는 실행 기록을 재생합니다. 명령을 실행하면 내 컴퓨터에서 임시 노드 두 개가 WebRTC로 메시지를 주고받습니다. 스크립트가 에이전트 역할을 하므로 계정이나 API 키가 필요 없습니다.',
  result:'세션 2에서 일부러 받은편지함을 건너뛰면 실패가 표시됩니다. 마지막에 세 건 모두 통과하는지 확인하세요.',
  expected:'예상 결과',setup:'빠른 시작',verify:'설치 검증 기록',
  orderTitle:'0.1.5가 뒤바뀐 프레임 순서를 복구하는 방법',
  order:'두 노드가 모두 0.1.5이면 연결마다 프레임에 번호를 붙입니다. 순서가 바뀌면 먼저 온 프레임을 최대 64개, 합계 2MiB까지 보관합니다. 빠진 프레임이 5초 안에 오지 않으면 연결을 닫고, 다시 연결했을 때 도착 영수증이 없는 메시지를 재전송합니다.',
  distinction:'두 번째 사례에서 일부러 누락한 것은 도착 영수증입니다. 세 연결에서 모두 프레임 순서 검사가 켜져 있었습니다. 내 연결 상태는 crowstamp peers로 확인할 수 있습니다.',
  faults:'복구 테스트 코드',changes:'기술 문서',linkChecks:'이 기록의 연결별 순서 검사',
  limit:'apply는 에이전트가 반영했다고 보고한 기록입니다. Crowstamp은 실제 코드 변경까지 확인하지 않습니다.',
  copy:'명령어 복사',copied:'복사 완료',selected:'복사할 명령어 선택됨',unavailable:'기록을 불러오지 못했습니다. 페이지를 새로 고쳐 보세요.',
  previous:'이전 단계',step:'단계',link:'연결',linkUp:'열림',linkDown:'닫힘',
  sent:'송신',arrived:'도착',read:'읽음',applied:'반영 보고',times:'회',noAck:'미확인',logged:'기록됨',again:'다른 사례 보기',
  title:['도착했는데','왜 안 읽었지?','두 번 보내고','한 번 읽었다.'],
  reasons:{'awaiting-arrival':'도착 영수증 대기 중','arrived-awaiting-read':'수신 노드에 저장됨','unread-at-checkpoint':'확인 지점에서 미열람','read-awaiting-outcome':'처리 결과 대기 중','applied':'에이전트가 반영을 보고함'},
  missing:'세션 2에서 받은편지함을 열지 않음',dup:'중복 1건 건너뜀',readLater:'세션 3에서 받은편지함을 엶',recovered:'세션 3에서 처리함',earlier:'부산 노드의 영수증',waiting:'유실을 단정할 근거가 없음',start:'부산 노드의 응답 대기 중',
  cases:[
   [
    [15,'서울에서 변경을 요청합니다','서울 에이전트가 API 요청에 헤더를 넣어 달라고 보냈습니다. 아직 보낸 기록만 있습니다. 부산에서는 무슨 일이 일어났을까요?','도착 영수증 보기'],
    [16,'부산 노드에 저장됐습니다','부산 노드가 도착 영수증을 돌려줬습니다. 에이전트는 아직 읽지 않았습니다. 아무리 기다려도 이 사실만으로는 실패로 판정하지 않습니다.','세션 2 확인하기'],
    [18,'세션 2가 요청을 놓쳤습니다','부산 노드에 요청이 도착했습니다. 다시 시작한 에이전트가 받은편지함을 열지 않고 checkpoint를 호출하면서 미열람 기록이 남았습니다.','세션 3에서 읽기'],
    [22,'세션 3이 요청을 읽었습니다','새 세션이 inbox를 호출하자 서울에 읽음 영수증이 도착했습니다. 에이전트가 처리 결과를 알릴 때까지 대기 상태로 남습니다.','반영 보고하기'],
    [24,'반영 보고가 도착했습니다','부산에서 apply를 한 번 호출해 통과로 바뀌었습니다. 아래 CLI 출력을 열면 이전 세션에서 놓친 기록도 볼 수 있습니다.','']
   ],
   [
    [30,'영수증이 돌아오지 않았습니다','데모에서 일부러 부산 노드의 영수증을 막았습니다. 서울에서는 도착했는지 알 수 없어 대기 상태로 남습니다.','다시 연결하기'],
    [34,'새 연결로 한 번 더 보냅니다','부산 노드를 다시 시작하고 WebRTC로 재연결했습니다. 서울에서는 도착 영수증을 못 받은 메시지를 같은 ID로 다시 보냅니다.','중복 확인하기'],
    [36,'두 번 보냈지만 한 건만 남았습니다','부산이 처음 도착한 기록을 다시 보내고, 다음 도착은 중복으로 표시합니다. 에이전트에게는 한 건만 기다리고 있습니다.','받은편지함 열기'],
    [39,'한 건만 읽었습니다','세션 4에서 inbox를 호출했습니다. 기록을 다시 동기화하고 메시지를 재전송했어도 받은편지함에는 한 건만 나타났습니다.','반영 보고하기'],
    [41,'반영 보고는 한 번입니다','두 번 보냈고 중복 한 건을 걸렀습니다. 에이전트가 한 번 읽고 한 번 반영했다고 기록했습니다.','']
   ]
  ]
 }
};
function localize(){
 const t=messages[lang];
 document.documentElement.lang=lang;
 $('.cases').setAttribute('aria-label',lang==='ko'?'재생할 사례':'Replay');
 $('#quickstart').href=lang==='ko'
  ? 'https://github.com/sinsickworks/crowstamp/blob/main/QUICKSTART.ko.md#2-데모한-기계-약-10초'
  : 'https://github.com/sinsickworks/crowstamp#demo';
 $('#order-doc').href=lang==='ko'
  ? 'https://github.com/sinsickworks/crowstamp/blob/v0.1.5/TECHNICAL.ko.md#프레임-순서-검사와-복구-015부터'
  : 'https://github.com/sinsickworks/crowstamp/blob/v0.1.5/CHANGELOG.md';
 $('#article').href=lang==='ko'?'./handoff.ko.html':'./handoff.html';
 $('#codex').href=lang==='ko'?'./codex.ko.html':'./codex.html';
 if($('#wsl')) $('#wsl').href=lang==='ko'?'./wsl.ko.html':'./wsl.html';
 if($('#recovery')) {
  $('#recovery').href=lang==='ko'?'./recovery.ko.html':'./recovery.html';
  $('#recovery span').textContent=lang==='ko'?'처리 보고는 한 번인데 왜 DB 값은 2일까?':'One completion report, two database writes';
 }
 if($('#clip').lang!==lang){
  $('#clip').lang=lang;
  $('#clip').src='./crowstamp-'+lang+'.mp4';
  $('#clip').setAttribute('aria-label',t.watch);
 }
 document.title=lang==='ko'?'Crowstamp MCP — 메시지는 도착했는데 왜 안 읽었지?':'Crowstamp MCP — The message arrived. Did the agent read it?';
 document.querySelectorAll('[data-i]').forEach(el=>el.textContent=t[el.dataset.i]);
 document.querySelectorAll('[data-case]').forEach(el=>el.setAttribute('aria-pressed',String(+el.dataset.case===mode)));
 $('#headline').replaceChildren(t.title[mode*2],document.createElement('br'),Object.assign(document.createElement('span'),{textContent:t.title[mode*2+1]}));
 $('#lang').textContent=lang==='en'?'한국어':'English';
 $('#lang').lang=lang==='en'?'ko':'en';
 const checks=$('#link-checks');
 checks.setAttribute('aria-label',t.linkChecks);
 checks.replaceChildren(...events.filter(e=>e.kind==='link-open').map(e=>{
  const item=document.createElement('li');
  const code=document.createElement('code');
  code.textContent=e.ordered?'order checked':'legacy frames';
  item.append(t.link+' '+e.link,code);
  return item;
 }));
 checks.hidden=!checks.childElementCount;
 return t;
}
const changes = [1,2,3].map(seq=>({id:'seoul#'+seq,seq,dir:'out',peer:'busan',kind:seq===3?'note':'task'}));
function delivery(upto,id){
 const evidence=events.filter(e=>e.n<=upto);
 const link=evidence.filter(e=>e.kind==='link-open'||e.kind==='link-closed').at(-1);
 const view={self:{label:'seoul'},peers:new Map([['busan',{label:'busan'}]]),
   links:new Map([['busan',{gen:link.link,state:link.kind==='link-open'?'open':'down'}]]),
   changes:new Map(changes.filter(c=>evidence.some(event=>event.kind==='queued'&&event.change===c.id)).map(c=>[c.id,c])), evidence};
 $('#mcp').textContent=formatWhy(whyNotApplied(view,{peer:'busan'}));
 $('#command').textContent='CLI  /  crowstamp delivery --id '+id+' --detail';
 return judge(view,{id}).deliveries[0];
}
function render(animate=true){
 const t=localize();
 const url=new URL(location.href);
 url.searchParams.set('lang',lang);
 if(!events.length){
  $('#step').textContent=t.unavailable;
  history.replaceState(null,'',url);
  return;
 }
 const steps=t.cases[mode];
 const [n,step,detail,cta]=steps[pos];
 const d=delivery(n,'seoul#'+(mode+2));
 const at = events.find(e=>e.n===n).at/1000;
 $('#event').textContent='T+'+at.toFixed(3)+' s';
 $('#number').textContent=t.step+' 0'+(pos+1)+' / 0'+steps.length;
 $('#step').textContent=step;
 $('#explain').textContent=detail;
 $('#go span').textContent=cta||t.again;
 $('#back').disabled=pos===0;
 $('#back').setAttribute('aria-label',t.previous);
 $('#restart').setAttribute('aria-label',t.reset);
 $('#msgid').textContent=d.id;
 $('#link').textContent=t.link+' '+d.link.now.gen+' / '+(d.link.now.state==='open'?t.linkUp:t.linkDown);
 $('#stamp').textContent=d.status.toUpperCase();
 $('#ticket').dataset.state=d.status;
 $('#metrics').replaceChildren(...['sent','arrived','read','applied'].map(key=>{
  const li=document.createElement('li');
  const count=d.counts[key];
  li.className=count?'ok':key==='read'&&d.status==='fail'?'miss':'';
  const output = key==='arrived'&&!count?t.noAck:count;
  li.append(t[key],Object.assign(document.createElement('strong'),{textContent:output}));
  return li;
 }));
 $('#reason').textContent=t.reasons[d.verdict];
 $('#footnote').textContent=(mode?[t.waiting,t.waiting,t.dup,t.dup,t.dup]:[t.start,t.earlier,t.missing,t.readLater,t.recovered])[pos];
 $('#cli').textContent=formatDelivery(d,'seoul',{detail:true});
 const ticket=$('#ticket');
 if(animate){ticket.classList.remove('print');void ticket.offsetWidth;ticket.classList.add('print')}
 if(animate && url.hash==='#demo') url.hash='';
 url.searchParams.set('case',mode===0?'unread':'retry');
 url.searchParams.set('step',pos+1);
 history.replaceState(null,'',url);
}
const pick=(i)=>{mode=i;pos=mode===0?2:0;render()};
localize();
$('#lang').onclick=()=>{
 lang=lang==='en'?'ko':'en';
 render(false);
};
$('#film').ontoggle=()=>{if(!$('#film').open)$('#clip').pause()};
let copyTimer;
$('#copy').onclick=async()=>{
 const command=$('#commands');
 const label=$('#copy span');
 try{
  await navigator.clipboard.writeText(command.textContent);
  label.textContent=messages[lang].copied;
 }catch{
  const range=document.createRange();
  range.selectNodeContents(command);
  const selection=window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  label.textContent=messages[lang].selected;
 }
 clearTimeout(copyTimer);
 copyTimer=setTimeout(()=>label.textContent=messages[lang].copy,2000);
};
events=await fetch('./v0.1.5/trace.json').then(r=>{if(!r.ok) throw new Error('Trace unavailable');return r.json()}).catch(()=>[]);
if(events.length){
 if(/^[1-5]$/.test(params.get('step'))) pos=Number(params.get('step'))-1;
 document.querySelectorAll('[data-case]').forEach(el=>el.onclick=()=>pick(+el.dataset.case));
 $('#back').onclick=()=>{pos=Math.max(0,pos-1);render()};
 $('#restart').onclick=()=>{pos=0;render()};
 $('#go').onclick=()=>{if(pos>=4){pick(1-mode)}else{pos++;render()}};
}else{
 document.querySelectorAll('[data-case],.controls button').forEach(button=>button.disabled=true);
 $('#raw').hidden=true;
}
render(false);
