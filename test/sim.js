const L=require('../src/logic');
const S=require('../src/scoring');
const Demo=require('../src/demo');

const botVisit=Demo.botVisit, shootVisit=Demo.shootVisit;

// Spielt ein aufgerufenes Spiel komplett über die Tablet-Eingaben (liveOp)
function playLive(st,id,rng){
  const info=L.matchInfo(st,id);
  const l=st.live[id];
  const op=(o)=>L.liveOp(st,id,{seq:l.seq,...o},rng);
  op({op:'ok',who:'a'});op({op:'ok',who:'b'});op({op:'draw'});
  if(rng()<.1) op({op:'starter',who:l.starter==='a'?'b':'a'}); // Schiri überstimmt das Los
  for(let g=0;g<2000;g++){
    const r=S.replay(l,info);
    if(r.done){
      let err='';try{op({op:'finish'});}catch(e){err=e.message;} if(!/bestätigen/.test(err)) throw 'finish ohne Bestätigung möglich';
      if(op({op:'endok',who:'a'}).result) throw 'gewertet nach nur einer Bestätigung';
      return op({op:'endok',who:'b'}).result;
    }
    const darts=info.kind==='shootout'?shootVisit(rng):botVisit(r.rest[r.toThrow],rng);
    op({op:'visit',darts});
    { const ev=L.visitEvent(st,id), sum=darts.reduce((q,d)=>q+d[0]*d[1],0);
      if(!ev||ev.board!==l.board||ev.darts.length!==darts.length) throw 'visitEvent '+JSON.stringify(ev);
      if(info.kind==='legs'&&!ev.bust&&ev.score!==sum) throw 'visitEvent Punkte '+JSON.stringify(ev);
      if(info.kind==='legs'&&ev.bust&&ev.score!==0) throw 'visitEvent Bust';
      if(info.kind==='shootout'&&ev.score!==sum) throw 'visitEvent Shootout'; }
    if(l.visits.length===1){let ok=false;try{op({op:'starter',who:'a'});}catch(e){ok=/läuft schon/.test(e.message);}if(!ok) throw 'Anwurf nach erster Aufnahme änderbar';}
    if(rng()<.03){op({op:'undo'});op({op:'visit',darts});} // Schiri korrigiert sich
  }
  throw 'Spiel endet nicht '+id;
}

function sim(N,seed=1){
  let s=seed;const rng=()=>((s=(s*16807)%2147483647)/2147483647);
  const st=L.defaultState();
  for(let i=1;i<=N;i++) st.players.push({id:'p'+i,name:'Spieler '+i,checkedIn:true});
  L.drawAndCreateGroup(st,rng);
  // check no rematch
  const seen=new Set();
  for(const m of st.group){const k=[m.a,m.b].sort().join('-');if(seen.has(k))throw 'rematch '+k;seen.add(k);}
  let guard=0,calls=0,withSchiri=0;const counted=new Set();
  while(st.phase!=='done'&&guard++<1000){
    L.autoAssign(st);
    const fl=L.resolveFinals(st);
    const calledG=st.group.filter(m=>m.status==='called');
    const calledF=fl.filter(m=>m.call&&!m.winner);
    // Schiri-Regeln: niemand spielt und schreibt gleichzeitig, niemand schreibt zwei Spiele
    const playing=new Set(),schiris=new Set();
    for(const m of [...calledG,...calledF]){playing.add(m.a);playing.add(m.b);}
    for(const m of [...calledG,...calledF]){
      const l=st.live[m.id];if(!l) throw 'kein live '+m.id;
      if(!counted.has(m.id)){counted.add(m.id);calls++;if(l.schiri)withSchiri++;}
      if(l.schiri){if(playing.has(l.schiri)||schiris.has(l.schiri)) throw 'Schiri doppelt belegt '+l.schiri;schiris.add(l.schiri);}
    }
    if(st.phase==='group'&&!calledG.length&&st.group.every(m=>m.status==='done')){Demo.resolveTie(st,rng);L.createFinals(st);continue;}
    const all=[...calledG.map(m=>m.id),...calledF.map(m=>m.id)];
    if(!all.length){console.log('stuck',st.phase);break;}
    // Korrektur: ein Champions-SF umdrehen, während das abhängige AF läuft → Aufruf muss neu entstehen
    if(st.phase==='finals'&&!st._fix){
      const af=calledF.find(m=>m.tree==='cf'&&m.roundIdx===1);
      if(af){
        const src=af.from.map(id=>fl.find(x=>x.id===id)).find(x=>x.result&&x.kind==='legs');
        if(src){const r=src.result;L.applyResult(st,src.id,{legsA:r.legsB,legsB:r.legsA,restA:r.restB,restB:r.restA},'korr');
          st._fix=1;L.autoAssign(st);
          const now=L.resolveFinals(st).find(x=>x.id===af.id);
          if(now.call&&(st.live[af.id].a!==now.a||st.live[af.id].b!==now.b)) throw 'veralteter Aufruf nach Korrektur '+af.id;
          continue;}
      }
    }
    const id=all[Math.floor(rng()*all.length)];
    L.applyResult(st,id,playLive(st,id,rng),'t');
  }
  const fl=L.resolveFinals(st);
  const champ=fl.find(m=>m.tree==='cf'&&m.target===3);
  if(st.phase!=='done') throw 'nicht fertig '+N;
  if(!st._fix) throw 'Korrektur-Fall nicht getestet '+N;
  console.log(N,'phase',st.phase,'group',st.group.length,'finals',fl.length,'played',fl.filter(m=>m.result).length,'champSize',st.finals.champ.size,'rs',st.finals.rs&&st.finals.rs.size,'playIn',st.finals.rs&&st.finals.rs.playIn.length,'schiri',`${withSchiri}/${calls}`,'champion',L.pname(st,champ.winner));
}
[48,47,52,56,40,36,32,20,64].forEach(n=>sim(n,n));

// Testmodus: bis Vorrunde fertig, dann bis Turnierende
{let s=7;const rng=()=>((s=(s*16807)%2147483647)/2147483647);
 const st=L.defaultState();for(let i=1;i<=46;i++) st.players.push({id:'p'+i,name:'S'+i,checkedIn:true});
 L.drawAndCreateGroup(st,rng);
 const a=Demo.play(st,'one',rng), b=Demo.play(st,'group',rng);
 if(a!==1||st.phase!=='group'||!st.group.every(m=>m.status==='done')) throw 'Demo bis Vorrunde';
 const c=Demo.play(st,'all',rng); if(st.phase!=='done') throw 'Demo bis Ende';
 console.log('demo: 1 +',b,'Vorrunde +',c,'Finals, phase',st.phase);}

// Stechen an der Grenze: 20 Spieler, 1 Runde, alle 2:0 mit Rest 100 → 10 Verlierer exakt gleich, Grenze bei 16
{const st=L.defaultState();st.settings.groupRounds=1;
 for(let i=1;i<=20;i++) st.players.push({id:'p'+i,name:'S'+i,checkedIn:true});
 L.drawAndCreateGroup(st,()=>0.5);
 st.group.slice(0,-1).forEach(m=>L.applyResult(st,m.id,{legsA:2,legsB:0,restA:0,restB:100},'t'));
 if(L.cutTie(st)) throw 'Stechen schon vor Ende der Vorrunde angezeigt';
 L.applyResult(st,st.group[st.group.length-1].id,{legsA:2,legsB:0,restA:0,restB:100},'t');
 let t=L.cutTie(st);
 if(!t||t.from!==11||t.to!==20||t.free!==6||t.next.length!==10) throw 'Stechen nicht erkannt '+JSON.stringify(t);
 let err='';try{L.createFinals(st);}catch(e){err=e.message;} if(!/Stechen/.test(err)) throw 'Finals trotz Stechen';
 // 1. Durchgang: Plätze 6/7 der Gruppe gleich (50) → nur diese werfen nochmal
 const sc={};t.next.forEach((id,i)=>{sc[id]=[90,80,70,60,55,50,50,40,30,20][i];});
 L.addTiebreakRound(st,sc); t=L.cutTie(st);
 if(t.resolved||t.next.length!==2) throw 'Stechen 2. Durchgang falsch '+JSON.stringify(t.next);
 const [x,y]=t.next; L.addTiebreakRound(st,{[x]:30,[y]:45}); t=L.cutTie(st);
 if(!t.resolved||t.order[5]!==y||t.order[6]!==x) throw 'Stechen-Reihenfolge falsch';
 const tab=L.standings(st).filter(r=>!r.sub);
 if(tab[15].id!==y||tab[16].id!==x||!tab[15].tie) throw 'Tabelle ohne Stechen-Reihenfolge';
 L.createFinals(st);
 if(!st.finals.champ.seeds.includes(y)||st.finals.champ.seeds.includes(x)) throw 'Falsch qualifiziert';
 console.log('stechen: 10 Gleiche, 2 Durchgänge, Platz 16 an',tab[15].name);}

// Testmodus-Setup wie über die API (demoSetup) und count
{let s=3;const rng=()=>((s=(s*16807)%2147483647)/2147483647);
 const st=L.defaultState();const r=Demo.setup(st,{players:47,subs:1},rng);
 if(r.players!==47||st.players.length!==48||st.group.length!==72) throw 'demoSetup '+JSON.stringify(r);
 if(Object.values(st.live).some(l=>!l.schiri)) throw 'demoSetup ohne Schiri';
 if(Demo.play(st,'count',rng,5)!==5) throw 'count';
 if(L.finaleLive(st)!==null||L.risingStar(st)!==null) throw 'Finale live vor den Finalrunden';
 Demo.play(st,'all',rng); if(st.phase!=='done') throw 'demoSetup bis Ende';
 // LED: Finale-Stand und Rising Star nach Turnierende
 const fin=L.finaleLive(st), fm=L.resolveFinals(st).find(m=>m.tree==='cf'&&m.short==='F');
 if(!fin||!fin.done||Math.max(fin.la,fin.lb)!==3||fin.winner!==(fm.winner===fm.a?'a':'b')||!/^\S+( \S\.)?$/.test(fin.a)) throw 'finaleLive '+JSON.stringify(fin);
 const rsF=L.resolveFinals(st).find(m=>m.tree==='rs'&&m.short==='F');
 if(!L.risingStar(st)||L.risingStar(st)!==rsF.winner) throw 'risingStar';
 if(L.champion(st)!==fm.winner) throw 'champion';
 console.log('demoSetup: 47 + 1 Ersatz, 72 Vorrundenspiele, bis Turnierende ok');}

// Rollen: Turnierleitung darf Turnierbetrieb, aber keine Admin-Aktionen und nur bestimmte Einstellungen
{const R=require('../src/roles');const chk=(c,m)=>{if(!c) throw 'Rollen: '+m;};
 chk(R.allowed('admin','resetAll',{}),'Admin resetAll');
 chk(R.allowed('leitung','result',{}),'Leitung result');chk(R.allowed('leitung','setSchiri',{}),'Leitung setSchiri');chk(R.allowed('leitung','draw',{}),'Leitung draw');
 chk(!R.allowed('leitung','demoPlay',{}),'Leitung demoPlay');chk(!R.allowed('leitung','resetAll',{}),'Leitung resetAll');chk(!R.allowed('leitung','importState',{}),'Leitung import');
 chk(R.allowed('leitung','settings',{tickerMessage:'x',autoCall:true}),'Leitung Lauftext');
 chk(R.allowed('leitung','settings',{matrixColor:'auto',matrixBg:'stars',tickerParts:{aufrufe:false}}),'Leitung Laufschrift-Farbe/Inhalt');chk(R.allowed('leitung','matrixCreative',{}),'Leitung Animation');chk(!R.allowed('leitung','settings',{matrixEnabled:true}),'Leitung Laufschrift an');chk(!R.allowed('leitung','settings',{matrixUrl:'x'}),'Leitung Laufschrift-IP');
 chk(!R.allowed('leitung','settings',{name:'x'}),'Leitung Name');chk(!R.allowed('leitung','settings',{publicUrl:'http://x'}),'Leitung URL');
 chk(!R.allowed(null,'result',{}),'ohne Rolle');chk(!R.allowed('zuschauer','result',{}),'Zuschauer');
 console.log('rollen: ok');}
{ // Lauftext: Inhalte einzeln schaltbar, alles aus = leer (Laufschrift dunkel)
  const st = L.defaultState(); st.settings.tickerMessage = 'Hallo'; st.log = [{ text: 'A 2:0 B' }];
  const t = () => L.tickerText(st);
  if (!(t().includes('Hallo') && t().includes('A 2:0 B'))) throw new Error('Lauftext: alles an');
  st.settings.tickerParts = { nachricht: false, aufrufe: true, ergebnisse: true };
  if (t().includes('Hallo') || !t().includes('A 2:0 B')) throw new Error('Lauftext: Nachricht aus');
  st.settings.tickerParts = { nachricht: false, aufrufe: false, ergebnisse: false };
  if (t() !== '') throw new Error('Lauftext: alles aus');
  st.settings.tickerParts = { nachricht: true, aufrufe: true, ergebnisse: false }; st.settings.tickerMessage = '';
  if (t() !== '') throw new Error('Lauftext: leer ohne Nachricht und Aufrufe');
  console.log('lauftext: ok');
}
