// Opens the real app and checks that Jolt loads and soldiers fall as ragdolls. Usage: node appcheck.js <port> <shot.png> <program> [args...]
const { spawn } = require('child_process'), fs = require('fs'), path = require('path');
const [port, shot, exe, ...args] = process.argv.slice(2), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) bad++; return c; };
(async () => {
  const p = spawn(exe, [`--remote-debugging-port=${port}`, ...args], { stdio: 'ignore', detached: process.platform !== 'win32' }); p.on('error', e => { console.log('FAIL start ' + e.message); process.exit(1); });
  const stop = () => { try { process.platform === 'win32' ? spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) : process.kill(-p.pid, 'SIGTERM'); } catch (e) {} };
  const t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(0) + ' s'; setTimeout(() => { console.log('FAIL took too long'); stop(); setTimeout(() => process.exit(1), 1500); }, (+process.env.LIMIT||300)*1000);
  let pg; for (let i = 0; i < 120 && !pg; i++) { try { pg = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page' && !/^(about|devtools|chrome)/.test(x.url)); } catch (e) {} if (!pg) await sleep(500); }
  if (!ok(pg, 'app window opened, page ' + (pg ? pg.url.replace(/^(.{0,12}).*?([^\/]*\/[^\/]*)$/, '$1...$2') : 'none'))) { stop(); return process.exit(1); }
  let ws, id = 0, paused; const pend = {}, errs = [];
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend[i] = { res, rej }; setTimeout(() => { if (pend[i]) { delete pend[i]; rej(new Error('no answer to ' + method)); } }, 45000).unref(); ws.send(JSON.stringify({ id: i, method, params })); });
  const attach = async () => { ws = new WebSocket(pg.webSocketDebuggerUrl); ws.onmessage = onmsg; await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); };
  const onmsg = e => { const m = JSON.parse(e.data); if (m.id && pend[m.id]) { m.error ? pend[m.id].rej(new Error(m.error.message)) : pend[m.id].res(m.result); delete pend[m.id]; } else if (m.method === 'Debugger.paused') paused && paused(m.params); else if (m.method === 'Runtime.exceptionThrown') errs.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 250)); };
  const js = async c => { const r = await send('Runtime.evaluate', { expression: c, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400)); return r.result.value; };
  const until = async (c, s) => { const e = Date.now() + s * 1000; while (Date.now() < e) { try { const v = await js(c); if (v) return v; } catch (x) {} await sleep(500); } return null; };
  try {
    for (let k = 0; ; k++) { await attach(); try { await Promise.race([send('Runtime.enable'), sleep(12000).then(() => { throw new Error('no answer'); })]); break; } catch (e) { console.log('attach again', e.message); ws.close(); if (k > 5) throw e; await sleep(2000); } }
    await until("document.readyState==='complete'", 60);
    console.log('page:', await js("location.protocol+' | '+document.title+' | '+document.characterSet"));
    ok(await until("typeof window.JoltInit==='function'", 90), 'jolt.js loaded beside the game page (' + secs() + ')');
    // look inside the game through the debugger: pause in its own frame loop once and keep an evaluator there
    await send('Debugger.enable');
    for (let k = 0, got = false; k < 40 && !got; k++) { const hit = new Promise(r => paused = r); await send('Debugger.pause'); const h = await Promise.race([hit, sleep(8000).then(() => null)]); if (!h) continue;
      for (const f of h.callFrames) { const r = await send('Debugger.evaluateOnCallFrame', { callFrameId: f.callFrameId, returnByValue: true, expression: "typeof PHX==='object'&&typeof startMatch==='function'?(window.__ev=function(c){return eval(c)},window.E=function(c){return window.__ev(c)},true):false" }).catch(() => null); if (r && r.result && r.result.value === true) { got = true; break; } }
      paused = null; await send('Debugger.resume').catch(() => {}); if (!got) await sleep(300); }
    await send('Debugger.disable');
    ok(await until("E('PHX.st')===2", 60), 'Jolt Physics started inside the game (state ' + await js("E('PHX.st')") + ', ' + secs() + ')');
    ok(await js("E('typeof uxUse')==='undefined'&&!document.querySelector('.ult')&&!Object.values(E('AG_SIG')).some(x=>/\\[T\\]/.test(x.d))&&Object.values(E('AG_SIG')).every(x=>/\\[G\\]/.test(x.d))"), 'T ability is gone, every agent keeps G');
    await js(fs.readFileSync(path.join(__dirname, 'phys.js'), 'utf8'));
    await until("E('hzReady')", 60);
    await js("RUNBG(async()=>{await PSETUP('dust2','tdm');const r=await RAGTEST(3,['ak47','awp','he']);const z=Object.values(r.by).reduce((a,o)=>a+o.n,0);return {bodies:z,ms:r.msPerStep,maxFall:Math.max(...Object.values(r.by).map(o=>o.maxD)),sep:Math.max(...Object.values(r.by).map(o=>o.maxSep)),bad:r.bad.length,left:r.left,firstBad:r.bad[0]};})");
    const r = await until("__rt.st==='run'?null:(__rt.st==='done'?JSON.stringify(__rt.r):__rt.st)", 200); console.log('ragdolls:', r, '(' + secs() + ')');
    let o = null; try { o = JSON.parse(r); } catch (e) {} ok(o && o.bodies >= 6 && o.bad === 0, 'soldiers fall as ragdolls in the real app');
    // leave one body on screen for the picture
    await js("(()=>{const S=E('S');S.paused=true;return 1})()"); const pic = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null); if (pic) fs.writeFileSync(shot, Buffer.from(pic.data, 'base64'));
    ok(!errs.length, 'no script errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' || ') : ''));
  } catch (e) { ok(false, e.message); }
  stop(); await sleep(1500); process.exit(bad ? 1 : 0);
})();
