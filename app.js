/* ---------- utilidades ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cp = o => JSON.parse(JSON.stringify(o));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const eurF = new Intl.NumberFormat('pt-PT', {style:'currency', currency:'EUR'});
const eur = n => eurF.format(+n || 0);
const num = (n, d = 0) => new Intl.NumberFormat('pt-PT', {minimumFractionDigits:d, maximumFractionDigits:d}).format(+n || 0);
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset()*6e4).toISOString().slice(0,10); };
const fmtDate = d => d ? new Date(d + 'T12:00').toLocaleDateString('pt-PT', {day:'2-digit', month:'short', year:'numeric'}) : '—';
const hm = h => { h = +h || 0; const H = Math.floor(h), M = Math.round((h - H) * 60); return M === 60 ? `${H+1}h00` : `${H}h${String(M).padStart(2,'0')}`; };
const r2 = n => Math.round((+n || 0) * 100) / 100;
const val = id => { const e = document.getElementById(id); return e ? e.value : ''; };
const numv = id => parseFloat(String(val(id)).replace(',', '.')) || 0;

const MAT_COLORS = {PLA:'#4C8BF5', PETG:'#0A9E8F', ABS:'#D9822B', ASA:'#B05FD0', TPU:'#D9466F', Resina:'#7C8A2E', Outro:'#7A8784'};
const BRAND = {name:'Serras', hl:'3D', tag:'Impressão 3D · Decoração · Peças Personalizadas', amber:'#B26A12', amberLight:'#F4B04A', ink:'#0B0C0F'};
const DEF = {company:'Serras3D', docStyle:'serras3d', remindDays:5, kwh:0.16, labor:15, margin:40, failure:10, vat:23, low:150, delivery:5, payAdj:50,
  purgeG:1, packs:[],
  shopOn:true, shopDays:[1,2,3,4,5], shopStart:'09:00', shopEnd:'19:00',
  matPrices:{PLA:20, PETG:22, ABS:22, ASA:28, TPU:30, Resina:35},
  cNif:'', cAddress:'', cPhone:'', cEmail:'', cWeb:'', cIban:'', logo:'', pdfColor:'#B26A12',
  cond:'Preços em euros, com IVA incluído.'};
const COLS = ['spools','printers','maint','jobs','quotes','clients','parts','orders','plan','purchases','stock','fstock','sales','fairs','cash','leads','consign','claims','todos'];
const S = {spools:[], printers:[], maint:[], jobs:[], quotes:[], clients:[], parts:[], orders:[], plan:[], purchases:[], stock:[], fstock:[], sales:[], fairs:[], cash:[], leads:[], consign:[], claims:[], todos:[], settings:cp(DEF)};
const QSTATUS = {rascunho:['Rascunho',''], enviado:['Enviado','info'], aceite:['Aceite','ok'], recusado:['Recusado','bad']};
const DEFAULT_TASKS = [['Limpeza da base e bico', 50, 'h'], ['Lubrificação dos eixos', 200, 'h'], ['Verificar tensão das correias', 300, 'h'], ['Troca de bico', 500, 'hd', 180], ['Limpeza geral e aperto de parafusos', 30, 'd']];

let loaded = false, writeBlocked = false;

/* ---------- armazenamento (Supabase) ---------- */
// Todos os registos ficam numa tabela "docs" (workspace, coleção, id, dados JSON).
// Cada empresa é um "workspace"; os membros da equipa veem e alteram os mesmos dados.
const CFG = window.APP_CONFIG || {};
let sb = null, WS = null, ME = null, ROLE = 'membro', online = navigator.onLine, channel = null;
const cacheKey = () => `g3d-cache-${WS}`;
function saveCache(){ try{ localStorage.setItem(cacheKey(), JSON.stringify(S)); }catch(e){} }
function loadCache(){ try{ const d = JSON.parse(localStorage.getItem(cacheKey()) || 'null'); if (d){ COLS.concat('settings', 'backup').forEach(k => { if (d[k]) S[k] = d[k]; }); return true; } }catch(e){} return false; }
function applyRow(col, id, data){
  if (col === 'config'){ if (id === 'settings') S.settings = data ? cp(data) : cp(DEF); else if (id === 'backup') S.backup = data ? cp(data) : null; return; }
  if (!S[col]) return;
  const a = S[col], i = a.findIndex(x => x.id === id);
  if (!data){ if (i >= 0) a.splice(i, 1); return; }
  const o = {...cp(data), id};
  if (i >= 0) a[i] = o; else a.push(o);
}
function dbErr(error){
  const msg = String(error && (error.message || error.code) || '');
  if (!navigator.onLine || /fetch|network/i.test(msg)) toast('Sem ligação à internet. A alteração não foi guardada.');
  else if (/row-level security|permission|42501/i.test(msg)) toast('Não tem permissão para alterar estes dados.');
  else toast('Não foi possível guardar: ' + msg);
  throw error || new Error('save');
}
/* fila de envio: vendas, movimentos de stock e caixas podem ser gravados sem rede (feiras) e enviados depois */
const OFFLINE_OK = ['sales', 'fstock', 'cash', 'leads', 'todos', 'orders', 'clients', 'stock'];
const outKey = () => `g3d-outbox-${WS}`;
const outbox = () => { try{ return JSON.parse(localStorage.getItem(outKey()) || '[]'); }catch(e){ return []; } };
const saveOutbox = a => { try{ localStorage.setItem(outKey(), JSON.stringify(a)); }catch(e){} };
const netErr = e => !navigator.onLine || /fetch|network|load failed|timeout/i.test(String(e && (e.message || e.code) || ''));
function queue(op, col, id, data){ const a = outbox().filter(x => !(x.col === col && x.id === id)); a.push({op, col, id, data, at:new Date().toISOString()}); saveOutbox(a); renderNav(); }
let flushing = null;
function flushOutbox(){
  if (flushing) return flushing;
  flushing = (async () => {
    let a = outbox(), sent = 0;
    while (a.length){
      const x = a[0];
      const {error} = x.op === 'del' ? await sb.from('docs').delete().match({workspace_id:WS, collection:x.col, id:x.id}) : await sb.from('docs').upsert({workspace_id:WS, collection:x.col, id:x.id, data:x.data});
      if (error){ if (netErr(error)) break; console.error(error); }
      a.shift(); saveOutbox(a); sent++;
    }
    if (sent){ toast(`${sent} registo${sent === 1 ? '' : 's'} guardado${sent === 1 ? '' : 's'} sem rede ${sent === 1 ? 'foi enviado' : 'foram enviados'}.`); renderNav(); }
    return sent;
  })().finally(() => { flushing = null; });
  return flushing;
}
setInterval(() => { if (WS && outbox().length && navigator.onLine) flushOutbox().catch(() => {}); }, 30000);
async function put(col, obj){
  obj = cp(obj);
  if (col === 'spools' && !obj.serial) obj.serial = nextSerial();
  applyRow(col, obj.id, obj); saveCache(); scheduleRender();
  if (OFFLINE_OK.includes(col) && (!online || !navigator.onLine)){ queue('put', col, obj.id, obj); return; }
  let error; try{ ({error} = await sb.from('docs').upsert({workspace_id:WS, collection:col, id:obj.id, data:obj})); }catch(e){ error = e; }
  if (error && OFFLINE_OK.includes(col) && netErr(error)){ queue('put', col, obj.id, obj); return; }
  if (error){ await refetch().catch(() => {}); dbErr(error); }
}
async function del(col, id){
  applyRow(col, id, null); saveCache(); scheduleRender();
  if (OFFLINE_OK.includes(col) && (!online || !navigator.onLine)){ queue('del', col, id, null); return; }
  let error; try{ ({error} = await sb.from('docs').delete().match({workspace_id:WS, collection:col, id})); }catch(e){ error = e; }
  if (error && OFFLINE_OK.includes(col) && netErr(error)){ queue('del', col, id, null); return; }
  if (error){ await refetch().catch(() => {}); dbErr(error); }
}
/* número de série das bobines: B0001, B0002… nunca se repete (o maior já usado fica nas definições) */
let serialMax = 0;
const serialNum = x => { const m = /^B(\d+)$/i.exec(String(x || '').trim()); return m ? +m[1] : 0; };
function nextSerial(){
  serialMax = Math.max(serialMax, +(S.settings.serialMax || 0), ...S.spools.map(x => serialNum(x.serial)), 0) + 1;
  const n = serialMax; setTimeout(() => { if (+(S.settings.serialMax || 0) < n) putSettings({...S.settings, serialMax:n}); }, 300);
  return 'B' + String(n).padStart(4, '0');
}
// bobines antigas sem número: numerar pela data de compra (uma vez, depois de carregar)
let serialsChecked = false;
async function assignSerials(){
  if (serialsChecked || !loaded) return; serialsChecked = true;
  const miss = S.spools.filter(x => !x.serial).sort((a, b) => (a.bought || '').localeCompare(b.bought || '') || String(a.id).localeCompare(String(b.id)));
  for (const x of miss) await put('spools', x);
}
async function putSettings(s){ await put('config', {...cp(s), id:'settings'}); }
const settings = () => { const mp = {...DEF.matPrices, ...(S.settings.matPrices || {})};
  return {...DEF, ...S.settings, matPrices:mp, materials:Array.isArray(S.settings.materials) && S.settings.materials.length ? S.settings.materials : Object.entries(mp).map(([k, v]) => ({id:k, name:k, type:k, eurKg:v}))}; };

let rTimer = null;
function scheduleRender(){ clearTimeout(rTimer); rTimer = setTimeout(render, 40); }

async function refetch(){
  const fresh = {settings:cp(DEF), backup:null}; COLS.forEach(c => fresh[c] = []);
  for (let from = 0; ; from += 1000){
    const {data, error} = await sb.from('docs').select('collection,id,data').eq('workspace_id', WS).order('collection').order('id').range(from, from + 999);
    if (error) throw error;
    data.forEach(r => {
      if (r.collection === 'config'){ if (r.id === 'settings') fresh.settings = r.data; else if (r.id === 'backup') fresh.backup = r.data; }
      else if (fresh[r.collection]) fresh[r.collection].push({...r.data, id:r.id});
    });
    if (data.length < 1000) break;
  }
  Object.assign(S, fresh);
  outbox().forEach(x => applyRow(x.col, x.id, x.op === 'del' ? null : x.data));
  saveCache();
}
function subscribe(){
  if (channel) sb.removeChannel(channel);
  channel = sb.channel('docs-' + WS)
    .on('postgres_changes', {event:'*', schema:'public', table:'docs', filter:`workspace_id=eq.${WS}`}, p => {
      const row = p.eventType === 'DELETE' ? p.old : p.new;
      if (!row || (row.workspace_id && row.workspace_id !== WS)) return;
      applyRow(row.collection, row.id, p.eventType === 'DELETE' ? null : row.data); saveCache(); scheduleRender();
      if (row.collection === 'quotes' && p.eventType !== 'DELETE') setTimeout(autoOrders, 300);
      if (['orders', 'jobs', 'plan'].includes(row.collection)) syncOrderShares();
    })
    .subscribe(status => { if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setTimeout(subscribe, 5000); });
}

/* ---------- cópia de segurança ---------- */
const COL_NAMES = {quotes:'Orçamentos', orders:'Encomendas', plan:'Impressões planeadas', jobs:'Impressões registadas', parts:'Peças', clients:'Clientes', spools:'Bobines', purchases:'Compras', stock:'Materiais em stock', printers:'Impressoras', maint:'Manutenções', config:'Definições'};
async function fetchAllRows(){
  const rows = [];
  for (let from = 0; ; from += 1000){
    const {data, error} = await sb.from('docs').select('collection,id,data').eq('workspace_id', WS).order('collection').order('id').range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
const countBy = rows => rows.reduce((a, r) => (a[r.collection] = (a[r.collection] || 0) + 1, a), {});
const backupName = (suffix = '') => `${(settings().company || 'viana3d').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'viana3d'}-copia-${today()}${suffix}.json`;
// descarrega todos os dados da empresa (diretamente do servidor) num ficheiro JSON
async function exportBackup({silent = false, suffix = ''} = {}){
  let rows;
  try{ rows = await fetchAllRows(); }
  catch(e){ toast('Sem ligação ao servidor: não foi possível fazer a cópia.'); return false; }
  rows = rows.filter(r => !(r.collection === 'config' && r.id === 'backup'));
  const file = {app:'viana3d', formato:1, criadaEm:new Date().toISOString(), empresa:settings().company || '', por:ME ? ME.email : '', registos:rows.length, porColecao:countBy(rows), docs:rows};
  await downloads.save({filename:backupName(suffix), data:JSON.stringify(file), type:'application/json'});
  if (!silent){
    try{ await put('config', {id:'backup', date:today(), at:new Date().toISOString(), by:ME ? ME.email : '', registos:rows.length}); }catch(e){}
    toast(`Cópia descarregada: ${rows.length} registos. Guarde o ficheiro num sítio seguro (ex.: OneDrive, Google Drive).`);
  }
  return true;
}
function backupAge(){ const d = S.backup && S.backup.date; return d ? daysBetween(d, today()) : null; }
function backupPanel(){
  const age = backupAge(), b = S.backup, owner = ROLE === 'dono';
  return `<section class="panel"><div class="panel-h"><h2>Cópia de segurança</h2>${age === null ? '<span class="pill warn">Nunca foi feita</span>' : `<span class="pill ${age > 14 ? 'bad' : age > 7 ? 'warn' : 'ok'}">Última há ${age === 0 ? 'menos de 1 dia' : age === 1 ? '1 dia' : age + ' dias'}</span>`}</div>
    <p class="muted" style="margin:0">O plano gratuito do Supabase não guarda cópias dos seus dados. Descarregue uma cópia pelo menos uma vez por semana e guarde-a fora deste computador (OneDrive, Google Drive, pen USB).${b ? ` Última: ${fmtDate(b.date)}${b.by ? ' por ' + esc(b.by) : ''}, ${num(b.registos || 0)} registos.` : ''}</p>
    <div class="actions"><button type="button" class="btn primary" data-act="backup-export">Descarregar cópia agora</button>${owner ? '<label class="btn file-btn">Repor a partir de uma cópia…<input type="file" id="backup-file" accept=".json,application/json"></label>' : ''}</div>
    ${owner ? '' : '<p class="hint muted" style="margin:0">Só o dono da conta pode repor uma cópia.</p>'}
    <div class="bm" id="bm-box">${bmHtml()}</div>
  </section>`;
}
/* ---------- cópia semanal por email (função backup-email no Supabase + Resend) ---------- */
const WEEKDAYS = [[1, 'Segunda-feira'], [2, 'Terça-feira'], [3, 'Quarta-feira'], [4, 'Quinta-feira'], [5, 'Sexta-feira'], [6, 'Sábado'], [0, 'Domingo']];
async function bmLoad(){
  try{ const {data, error} = await sb.rpc('backup_mail_get', {ws:WS}); if (error) throw error; st.bm = data || null; }
  catch(e){ st.bm = {loadError:true}; }
  const box = $('#bm-box'); if (box) box.innerHTML = bmHtml();
}
function bmHtml(){
  if (st.bm === undefined){ setTimeout(bmLoad, 0); st.bm = 'loading'; }
  const b = st.bm, owner = ROLE === 'dono';
  const head = '<h3>Cópia semanal por email</h3>';
  if (b === 'loading') return head + '<p class="muted" style="margin:0">A carregar…</p>';
  if (b && b.loadError) return head + '<p class="muted" style="margin:0">Não foi possível ler a configuração (sem ligação?).</p>';
  const day = d => (WEEKDAYS.find(w => w[0] === d) || [])[1] || '';
  const status = !b ? '<span class="pill warn">Desligada</span>' : !b.enabled ? '<span class="pill">Desligada</span>' : b.lastStatus === 'erro' ? '<span class="pill bad">Falhou</span>' : b.lastSentAt ? '<span class="pill ok">Ativa</span>' : '<span class="pill info">Ativa · ainda não enviou</span>';
  const last = b && b.lastSentAt ? `Último envio: ${fmtDT(b.lastSentAt)} para ${esc(b.email)}.` : '';
  const err = b && b.lastStatus === 'erro' && b.lastError ? `<p class="badbox" style="margin:0">Último erro: ${esc(b.lastError)}</p>` : '';
  const info = b && b.enabled ? `${b.weekday === 0 || b.weekday === 6 ? 'Todos os' : 'Todas as'} ${day(b.weekday).toLowerCase().replace('-feira', 's-feiras').replace('sábado', 'sábados').replace('domingo', 'domingos')} de manhã, para <b>${esc(b.email)}</b>. ${last}` : last;
  if (!owner) return `${head}<p style="margin:0">${status} ${info || 'Só o dono da conta pode configurar.'}</p>${err}`;
  return `${head}<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${status}<span class="muted">${info}</span></div>${err}
    <p class="muted" style="margin:0">Uma vez por semana o servidor junta todos os dados num ficheiro (o mesmo da cópia acima, que se repõe aqui) e envia-o em anexo. Funciona mesmo com a aplicação fechada.</p>
    <label class="check"><input type="checkbox" id="bm-on" ${!b || b.enabled ? 'checked' : ''}> Enviar a cópia todas as semanas</label>
    <div class="row">${F('bm-email', 'Enviar para', inp('bm-email', b ? b.email : (ME && ME.email) || '', 'email'))}${F('bm-day', 'Dia da semana', sel('bm-day', WEEKDAYS, b ? b.weekday : 1))}
      <div class="field"><label for="bm-key">Chave do Resend</label><input id="bm-key" type="password" autocomplete="off" placeholder="${b && b.hasKey ? 'Guardada · deixe vazio para manter' : 're_…'}"></div></div>
    <details class="bm-help"><summary>Como obter a chave do Resend (grátis, 5 minutos)</summary><ol>
      <li>Crie uma conta em <a href="https://resend.com/signup" target="_blank" rel="noopener">resend.com</a> <b>com o email onde quer receber a cópia</b> (no plano grátis só se pode enviar para esse email).</li>
      <li>No Resend, abra <b>API Keys</b> → <b>Create API Key</b>, dê um nome (ex.: Viana3D) e escolha a permissão <b>Sending access</b>.</li>
      <li>Copie a chave (começa por <span class="mono">re_</span>), cole-a acima e carregue em <b>Guardar</b>. Depois use <b>Enviar agora</b> para testar.</li></ol>
      <p class="muted" style="margin:0">A chave fica guardada no servidor, numa área que a aplicação não consegue ler de volta.</p></details>
    <div class="actions" style="justify-content:flex-start"><button type="button" class="btn primary" data-act="bm-save">Guardar</button>${b ? '<button type="button" class="btn" data-act="bm-test">Enviar agora</button>' : ''}</div>`;
}
async function bmSave(){
  const email = val('bm-email').trim(), key = val('bm-key').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){ toast('Indique um email válido.'); return false; }
  if (!key && !(st.bm && st.bm.hasKey)){ toast('Cole a chave do Resend (veja "Como obter a chave").'); return false; }
  if (key && !/^re_[A-Za-z0-9_]{10,}$/.test(key)){ toast('A chave do Resend começa por "re_". Verifique se a copiou toda.'); return false; }
  const {error} = await sb.rpc('backup_mail_set', {ws:WS, p_enabled:$('#bm-on').checked, p_email:email, p_key:key || null, p_weekday:+val('bm-day')});
  if (error){ toast('Não foi possível guardar: ' + error.message); return false; }
  await bmLoad(); return true;
}
async function bmTest(){
  if (val('bm-key').trim() && !(await bmSave())) return;
  toast('A enviar a cópia…');
  let msg = '';
  try{
    const {data, error} = await sb.functions.invoke('backup-email', {body:{workspace:WS}});
    if (error){ try{ msg = (await error.context.json()).error; }catch(e){ msg = error.message; } }
    else if (data && data.error) msg = data.error;
  }catch(e){ msg = 'Sem ligação ao servidor.'; }
  await bmLoad();
  if (msg) toast('Não foi enviada: ' + msg); else toast('Cópia enviada. Veja o seu email (e a pasta de spam).');
}
async function importBackupFile(file){
  let data;
  try{ data = JSON.parse(await file.text()); }catch(e){ toast('Este ficheiro não é uma cópia válida (não consegui ler o JSON).'); return; }
  if (!data || data.app !== 'viana3d' || !Array.isArray(data.docs)){ toast('Este ficheiro não é uma cópia de segurança desta aplicação.'); return; }
  const docs = data.docs.filter(r => r && typeof r.collection === 'string' && typeof r.id === 'string' && r.data && typeof r.data === 'object' && (COLS.includes(r.collection) || (r.collection === 'config' && r.id === 'settings')));
  if (!docs.length){ toast('A cópia não tem registos.'); return; }
  let cur; try{ cur = countBy((await fetchAllRows()).filter(r => !(r.collection === 'config' && r.id === 'backup'))); }catch(e){ toast('Sem ligação ao servidor.'); return; }
  const inFile = countBy(docs), keys = Object.keys(COL_NAMES).filter(k => inFile[k] || cur[k]);
  openDlg('Repor cópia de segurança', `
    <p style="margin:0">Cópia de <b>${data.criadaEm ? new Date(data.criadaEm).toLocaleString('pt-PT') : '?'}</b>${data.empresa ? ` · ${esc(data.empresa)}` : ''}${data.por ? ` · feita por ${esc(data.por)}` : ''}</p>
    <div class="tbl-wrap"><table><thead><tr><th>Dados</th><th class="r">Na cópia</th><th class="r">Agora</th></tr></thead><tbody>${keys.map(k => `<tr><td>${COL_NAMES[k]}</td><td class="r num">${inFile[k] || 0}</td><td class="r num">${cur[k] || 0}</td></tr>`).join('')}</tbody></table></div>
    <div class="radios"><span class="eyebrow">Como repor</span>
      <label class="check"><input type="radio" name="bk-mode" value="juntar" checked> <span><b>Juntar</b>: repõe os registos da cópia e mantém os que foram criados depois dela.</span></label>
      <label class="check"><input type="radio" name="bk-mode" value="substituir"> <span><b>Substituir tudo</b>: os dados ficam exatamente como na cópia; o que não estiver na cópia é apagado.</span></label></div>
    <p class="ctx">Antes de repor, é descarregada automaticamente uma cópia do estado atual, para poder voltar atrás.</p>`,
  {submit:'Repor cópia', handler: async () => {
    const mode = (document.querySelector('input[name="bk-mode"]:checked') || {}).value || 'juntar';
    const btn = document.querySelector('#dlg-form button[type=submit]'); if (btn){ btn.disabled = true; btn.textContent = 'A repor…'; }
    if (!(await exportBackup({silent:true, suffix:'-antes-de-repor'}))) return;
    try{
      const rows = docs.map(r => ({workspace_id:WS, collection:r.collection, id:r.id, data:r.data}));
      for (let i = 0; i < rows.length; i += 200){ const {error} = await sb.from('docs').upsert(rows.slice(i, i + 200)); if (error) throw error; }
      let removed = 0;
      if (mode === 'substituir'){
        const keep = new Set(docs.map(r => r.collection + '/' + r.id));
        const extra = (await fetchAllRows()).filter(r => !keep.has(r.collection + '/' + r.id) && !(r.collection === 'config' && r.id === 'backup'));
        const byCol = {}; extra.forEach(r => (byCol[r.collection] = byCol[r.collection] || []).push(r.id));
        for (const [c, ids] of Object.entries(byCol)) for (let i = 0; i < ids.length; i += 200){
          const {error} = await sb.from('docs').delete().eq('workspace_id', WS).eq('collection', c).in('id', ids.slice(i, i + 200)); if (error) throw error;
        }
        removed = extra.length;
      }
      await refetch(); closeDlg(); render();
      toast(`Cópia reposta: ${rows.length} registos${removed ? `, ${removed} apagados` : ''}.`);
    }catch(e){ await refetch().catch(() => {}); render(); toast('A reposição falhou a meio: ' + (e.message || e) + '. Pode repor a cópia "antes-de-repor" que foi descarregada.'); }
  }});
}

/* ---------- início de sessão ---------- */
function showAuth(mode = 'login', msg = ''){
  document.body.classList.add('auth-mode');
  const box = $('#auth');
  box.hidden = false; $('#app').hidden = true;
  const title = {login:'Entrar', signup:'Criar conta', reset:'Recuperar palavra-passe', newpass:'Nova palavra-passe'}[mode];
  box.innerHTML = `<form class="auth-card" id="auth-form" data-mode="${mode}" novalidate>
    <div class="auth-brand"><span class="logo-tile"><svg class="logo-sym" viewBox="0 0 120 100" width="34" height="28" aria-hidden="true"><defs><clipPath id="auth-sym"><path d="M0 100 L40 26 L55 50 L74 12 L120 100 Z"></path></clipPath></defs><g clip-path="url(#auth-sym)" fill="#f4b04a"><rect x="0" y="12" width="120" height="5"></rect><rect x="0" y="20" width="120" height="5"></rect><rect x="0" y="28" width="120" height="5"></rect><rect x="0" y="36" width="120" height="5"></rect><rect x="0" y="44" width="120" height="5"></rect><rect x="0" y="52" width="120" height="5"></rect><rect x="0" y="60" width="120" height="5"></rect><rect x="0" y="68" width="120" height="5"></rect><rect x="0" y="76" width="120" height="5"></rect><rect x="0" y="84" width="120" height="5"></rect><rect x="0" y="92" width="120" height="5"></rect></g></svg></span><div><b>Serras<span>3D</span></b><small>Gestão · orçamentos, encomendas e produção</small></div></div>
    <h1>${title}</h1>
    ${msg ? `<p class="auth-msg">${esc(msg)}</p>` : ''}
    ${mode !== 'newpass' ? `<div class="field"><label for="a-email">Email</label><input id="a-email" type="email" autocomplete="email" required></div>` : ''}
    ${mode === 'login' || mode === 'signup' || mode === 'newpass' ? `<div class="field"><label for="a-pass">Palavra-passe</label><input id="a-pass" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" minlength="8" required>${mode !== 'login' ? '<span class="hint">Pelo menos 8 caracteres.</span>' : ''}</div>` : ''}
    <button class="btn primary" type="submit">${mode === 'login' ? 'Entrar' : mode === 'signup' ? 'Criar conta' : mode === 'reset' ? 'Enviar link de recuperação' : 'Guardar palavra-passe'}</button>
    <div class="auth-links">
      ${mode === 'login' ? '<button type="button" class="linkbtn2" data-auth="signup">Criar conta</button><button type="button" class="linkbtn2" data-auth="reset">Esqueci-me da palavra-passe</button>' : '<button type="button" class="linkbtn2" data-auth="login">Voltar a entrar</button>'}
    </div>
    ${mode === 'signup' ? '<p class="hint">Se foi convidado por um colega, use o mesmo email do convite: entra logo na equipa dele.</p>' : ''}
  </form>`;
  const f = box.querySelector('input'); if (f) f.focus();
}
async function authSubmit(form){
  const mode = form.dataset.mode, email = val('a-email').trim(), pass = val('a-pass');
  const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
  try{
    if (mode === 'login'){
      const {error} = await sb.auth.signInWithPassword({email, password:pass});
      if (error) return showAuth('login', /confirm/i.test(error.message) ? 'Confirme primeiro o seu email (veja a caixa de correio).' : 'Email ou palavra-passe errados.');
    } else if (mode === 'signup'){
      if (pass.length < 8) return showAuth('signup', 'A palavra-passe tem de ter pelo menos 8 caracteres.');
      const {data, error} = await sb.auth.signUp({email, password:pass, options:{emailRedirectTo:location.origin + location.pathname}});
      if (error) return showAuth('signup', error.message);
      if (!data.session) return showAuth('login', 'Conta criada. Enviámos um email de confirmação: abra o link e depois entre aqui.');
    } else if (mode === 'reset'){
      const {error} = await sb.auth.resetPasswordForEmail(email, {redirectTo:location.origin + location.pathname});
      return showAuth('login', error ? error.message : 'Se o email existir, recebe um link para definir nova palavra-passe.');
    } else if (mode === 'newpass'){
      if (pass.length < 8) return showAuth('newpass', 'A palavra-passe tem de ter pelo menos 8 caracteres.');
      const {error} = await sb.auth.updateUser({password:pass});
      if (error) return showAuth('newpass', error.message);
      toast('Palavra-passe alterada.'); await startSession();
    }
  } finally { btn.disabled = false; }
}
document.addEventListener('click', e => { const b = e.target.closest('[data-auth]'); if (b) showAuth(b.dataset.auth); });
document.addEventListener('submit', e => { if (e.target.id === 'auth-form'){ e.preventDefault(); e.stopImmediatePropagation(); authSubmit(e.target); } }, true);

let sessionBusy = null;
function startSession(){ if (!sessionBusy) sessionBusy = runSession().finally(() => { sessionBusy = null; }); return sessionBusy; }
async function runSession(){
  const {data:{session}} = await sb.auth.getSession();
  if (!session){ showAuth('login'); return; }
  ME = session.user;
  document.body.classList.remove('auth-mode'); $('#auth').hidden = true; $('#app').hidden = false;
  // workspace: lembrado neste aparelho para abrir já com os dados em cache
  WS = localStorage.getItem('g3d-ws-' + ME.id);
  if (WS && loadCache()){ loaded = true; render(); }
  else render();
  try{
    const {data, error} = await sb.rpc('bootstrap');
    if (error) throw error;
    WS = data.workspace_id; ROLE = data.role || 'membro';
    localStorage.setItem('g3d-ws-' + ME.id, WS);
    if (!loaded) loadCache();
    online = true; await flushOutbox().catch(() => {});
    await refetch(); loaded = true; subscribe(); render(); setTimeout(assignSerials, 500); setTimeout(autoOrders, 800); syncOrderShares();
  }catch(err){
    if (loaded){ online = false; render(); toast('Sem ligação: a mostrar os dados guardados neste aparelho.'); }
    else { $('#view').innerHTML = `<div class="empty"><b>Não foi possível ligar ao servidor.</b><span>${esc(err.message || '')}</span><button class="btn" onclick="location.reload()">Tentar de novo</button></div>`; }
  }
}
async function signOut(){
  if (channel) sb.removeChannel(channel);
  await sb.auth.signOut();
  Object.assign(S, {settings:cp(DEF)}); COLS.forEach(c => S[c] = []); loaded = false; WS = null;
  showAuth('login', 'Sessão terminada.');
}

/* ---------- equipa ---------- */
async function loadTeam(){
  const [m, i] = await Promise.all([
    sb.from('workspace_members').select('user_id,email,role,created_at').eq('workspace_id', WS).order('created_at'),
    sb.from('workspace_invites').select('email,role,created_at').eq('workspace_id', WS).order('created_at')]);
  return {members:m.data || [], invites:i.data || []};
}
async function renderTeam(){
  const box = $('#team'); if (!box) return;
  let t; try{ t = await loadTeam(); }catch(e){ box.innerHTML = '<p class="muted">Sem ligação.</p>'; return; }
  const owner = ROLE === 'dono';
  box.innerHTML = `<ul class="alerts">${t.members.map(m => `<li><span class="pill ${m.role === 'dono' ? 'info' : ''}">${m.role === 'dono' ? 'Dono' : 'Membro'}</span><div class="txt">${esc(m.email || '—')}${m.user_id === ME.id ? ' <small>(você)</small>' : ''}</div>${owner && m.user_id !== ME.id ? `<button type="button" class="btn ghost sm danger" data-act="team-rm" data-id="${m.user_id}">Remover</button>` : ''}</li>`).join('')}
    ${t.invites.map(i => `<li><span class="pill warn">Convidado</span><div class="txt">${esc(i.email)}<small>Ainda não criou conta</small></div>${owner ? `<button type="button" class="btn ghost sm" data-act="team-uninvite" data-id="${esc(i.email)}">Cancelar</button>` : ''}</li>`).join('')}</ul>
    ${owner ? `<div class="addpart"><input id="team-email" type="email" placeholder="email do colega" aria-label="Email do colega"><button type="button" class="btn" data-act="team-invite">Convidar</button></div><p class="hint muted" style="margin:0">O colega cria conta na aplicação com este email e entra automaticamente na equipa.</p>` : '<p class="hint muted">Só o dono da conta pode convidar ou remover pessoas.</p>'}`;
}
async function teamAction(a, id){
  if (a === 'team-invite'){
    const email = val('team-email').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)){ toast('Indique um email válido.'); return; }
    const {data, error} = await sb.rpc('invite_member', {ws:WS, mail:email});
    if (error){ toast(error.message); return; }
    toast(data === 'added' ? 'Adicionado à equipa.' : 'Convite registado. Peça ao colega para criar conta com este email.');
  } else if (a === 'team-uninvite'){
    const {error} = await sb.from('workspace_invites').delete().match({workspace_id:WS, email:id}); if (error){ toast(error.message); return; }
  } else if (a === 'team-rm'){
    const {error} = await sb.from('workspace_members').delete().match({workspace_id:WS, user_id:id}); if (error){ toast(error.message); return; }
    toast('Removido da equipa.');
  }
  renderTeam();
}

/* ---------- ficheiros: guardar e partilhar ---------- */
const downloads = {
  async save({filename, data, type}){
    const blob = data instanceof Blob ? data : new Blob([data], {type: type || (/\.pdf$/i.test(filename) ? 'application/pdf' : /\.csv$/i.test(filename) ? 'text/csv;charset=utf-8' : 'application/octet-stream')});
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
};
function canShareFile(file){ try{ return !!(navigator.canShare && navigator.canShare({files:[file]})); }catch(e){ return false; } }

async function init(){
  window.addEventListener('hashchange', render);
  window.addEventListener('online', () => { online = true; if (WS) flushOutbox().catch(() => {}).then(() => refetch()).then(render).catch(() => {}); render(); });
  window.addEventListener('offline', () => { online = false; render(); });
  if (!CFG.supabaseUrl || !CFG.supabaseAnonKey || !window.supabase){
    $('#auth').hidden = false; $('#app').hidden = true;
    $('#auth').innerHTML = '<div class="auth-card"><h1>Falta configurar</h1><p>Indique o endereço e a chave pública do Supabase no ficheiro <code>config.js</code> (ver README).</p></div>';
    return;
  }
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {auth:{persistSession:true, autoRefreshToken:true, detectSessionInUrl:true}});
  const pub = /^#orcamento=([\w-]{16,})$/.exec(location.hash);
  if (pub){ publicQuote(pub[1]); return; }
  const pubo = /^#pedido=([\w-]{16,})$/.exec(location.hash);
  if (pubo){ publicOrder(pubo[1]); return; }
  sb.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') showAuth('newpass', 'Escolha uma nova palavra-passe.');
    if (event === 'SIGNED_IN' && !WS) startSession();
  });
  await startSession();
}

/* ---------- cálculos ---------- */
const spoolLabel = s => `${s.material} · ${s.color}`;
const spoolEurKg = s => s && s.weight ? s.price / s.weight * 1000 : 0;
const spoolRemain = s => Math.max(0, +s.remaining || 0);
function spoolStatus(s){
  const r = spoolRemain(s), low = settings().low;
  if (r <= 0) return ['Esgotada','bad'];
  if (r <= low) return ['Stock baixo','warn'];
  return ['Disponível','ok'];
}
// tarefa de manutenção: a cada X horas de impressão (unit 'h') ou a cada X dias (unit 'd')
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 864e5);
// unit 'hd': a cada X horas OU Y dias, o que vier primeiro (interval = horas, intervalDays = dias)
function taskState(p, t){
  const byHours = iv => { const since = (+p.hours || 0) - (+t.last || 0); return {since, iv, pct:iv ? since / iv : 0, left:iv - since, u:'h', days:false, due:''}; };
  const byDays = iv => { const since = t.lastDate ? daysBetween(t.lastDate, today()) : 0; return {since, iv, pct:iv ? since / iv : 0, left:iv - since, u:'dias', days:true, due:t.lastDate ? addDaysStr(t.lastDate, iv) : ''}; };
  const parts = t.unit === 'd' ? [byDays(+t.interval || 0)] : t.unit === 'hd' ? [byHours(+t.interval || 0), byDays(+t.intervalDays || 0)] : [byHours(+t.interval || 0)];
  parts.forEach(x => { x.cls = x.pct >= 1 ? 'bad' : (x.days ? x.left <= Math.max(2, Math.ceil(x.iv * .15)) : x.pct >= .85) ? 'warn' : ''; });
  const rank = {bad:2, warn:1, '':0};
  const main = parts.slice().sort((a, b) => rank[b.cls] - rank[a.cls] || b.pct - a.pct)[0];
  return {...main, parts, either:parts.length > 1};
}
const taskEvery = t => t.unit === 'hd' ? `a cada ${num(t.interval)} h ou ${num(t.intervalDays)} dias, o que vier primeiro` : `a cada ${num(t.interval)} ${t.unit === 'd' ? (+t.interval === 1 ? 'dia' : 'dias') : 'h'}`;
/* ---------- biblioteca de materiais: preço de referência (€/kg) usado em todos os orçamentos ---------- */
const MATTYPES = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PC', 'Nylon', 'Resina'];
const libMats = () => settings().materials;
const libFind = id => { if (!id) return null; const L = libMats(), U = String(id).toUpperCase(); return L.find(m => m.id === id) || L.find(m => m.name.toUpperCase() === U) || L.find(m => (m.type || '').toUpperCase() === U) || null; };
const baseTypes = () => [...new Set(MATTYPES.concat(libMats().map(m => m.type)).filter(t => t && t !== 'Outro'))].concat('Outro');
// material da biblioteca de uma bobine: o escolhido na bobine, ou o primeiro do mesmo tipo
const spoolLib = sp => sp ? (libMats().find(m => m.id === sp.matId) || libFind(sp.material)) : null;
// preço de referência de um filamento (aceita o código 'm:…'/'s:…' ou o objeto do filamento, que pode trazer lib = material da peça)
function matEurKg(f){
  const code = typeof f === 'string' ? f : (f && f.mat) || '', lib = typeof f === 'object' && f ? f.lib : '';
  if (!code) return 0;
  if (code.startsWith('s:')){
    const sp = S.spools.find(x => x.id === code.slice(2));
    const m = (sp && sp.matId && libMats().find(x => x.id === sp.matId)) || (lib && libFind(lib)) || spoolLib(sp);
    return m ? +m.eurKg || 0 : sp ? spoolEurKg(sp) : 0;
  }
  const m = libFind(code.slice(2)); return m ? +m.eurKg || 0 : 0;
}
function matLabel(code){
  if (!code) return '—';
  if (code.startsWith('s:')){ const sp = S.spools.find(x => x.id === code.slice(2)); return sp ? spoolLabel(sp) : 'Bobine removida'; }
  const m = libFind(code.slice(2)); return m ? m.name : code.slice(2) + ' (fora da biblioteca)';
}
/* ---------- vários filamentos por peça (até 20) ---------- */
const MAXF = 20;
// lista de filamentos de uma peça / linha de orçamento / impressão planeada (aceita o formato antigo de um só filamento)
function filsOf(x){
  if (x && Array.isArray(x.fils) && x.fils.length) return x.fils.slice(0, MAXF).map(f => ({mat:f.mat || '', grams:+f.grams || 0, hex:f.hex || '', spoolId:f.spoolId || '', ...(f.lib ? {lib:f.lib} : {})}));
  return [{mat:(x && x.mat) || '', grams:+(x && x.grams) || 0, hex:'', spoolId:(x && x.spoolId) || ''}];
}
const sumG = fs => fs.reduce((a, f) => a + (+f.grams || 0), 0);
function withFils(x, fils){ fils = fils.slice(0, MAXF); return {...x, fils, grams:r2(sumG(fils)), mat:(fils[0] || {}).mat || ''}; }
// bobines gastas numa impressão registada
function usesOf(j){
  if (j && Array.isArray(j.uses) && j.uses.length) return j.uses.map(u => ({spoolId:u.spoolId || '', grams:+u.grams || 0}));
  return j && (j.spoolId || +j.grams) ? [{spoolId:j.spoolId || '', grams:+j.grams || 0}] : [];
}
const spoolHex = id => (S.spools.find(s => s.id === id) || {}).hex || '';
const matHex = code => code && code.startsWith('s:') ? spoolHex(code.slice(2)) : '';
const swatch = hex => `<i class="sw" style="background:${esc(hex || 'transparent')}"></i>`;
// distância entre duas cores #rrggbb (0 = iguais)
function hexDist(a, b){ const p = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); return m ? [0, 2, 4].map(i => parseInt(m[1].substr(i, 2), 16)) : null; }; const x = p(a), y = p(b); if (!x || !y) return 999; return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); }
// melhor bobine para um material (e cor, se conhecida) com filamento suficiente
function bestSpool(type, hex, need, libId){
  let list = S.spools.filter(s => s.material === type && spoolRemain(s) > 0);
  if (libId){ const own = list.filter(s => (spoolLib(s) || {}).id === libId); if (own.length) list = own; }
  if (!list.length) return null;
  const enough = list.filter(s => spoolRemain(s) >= (need || 0)), pool = enough.length ? enough : list;
  return pool.slice().sort((a, b) => (hex ? hexDist(a.hex, hex) - hexDist(b.hex, hex) : 0) || spoolRemain(b) - spoolRemain(a))[0];
}
const filsText = x => [...new Set(filsOf(x).map(f => matLabel(f.mat)))].join(', ');
const filsTypes = x => [...new Set(filsOf(x).map(f => matType(f.mat)).filter(Boolean))].join(' + ');

/* ---------- pagamento: adjudicação / entrega ---------- */
function paySplit(q, total){
  const raw = q && q.payAdj != null && q.payAdj !== '' ? +q.payAdj : settings().payAdj;
  const pAdj = Math.min(100, Math.max(0, isNaN(raw) ? 50 : raw)), adj = r2(total * pAdj / 100);
  return {pAdj, pEnt:r2(100 - pAdj), adj, ent:r2(total - adj)};
}
const pctTxt = v => num(v, v % 1 ? 1 : 0) + '%';
const payText = ps => ps.pAdj >= 100 ? `Pagamento total na adjudicação: ${eur(ps.adj)}.` : ps.pAdj <= 0 ? `Pagamento total na entrega: ${eur(ps.ent)}.`
  : `Pagamento: ${pctTxt(ps.pAdj)} na adjudicação (${eur(ps.adj)}) e ${pctTxt(ps.pEnt)} na entrega (${eur(ps.ent)}).`;
// as condições antigas tinham a percentagem escrita à mão: tira essa frase para não contradizer o orçamento
const condText = () => String(settings().cond || '').replace(/^[ \t]*Pagamento:[^\n]*adjudica[^\n]*(\n|$)/gim, '').trim();

// purga das trocas de cor (por unidade) e materiais do stock (ímanes, parafusos, embalagem…)
const purgeOf = it => (+it.changes || 0) * (it.purgeG == null || it.purgeG === '' ? settings().purgeG : +it.purgeG || 0);
const stockById = id => S.stock.find(x => x.id === id);
const stockCostOf = uses => (uses || []).reduce((a, u) => a + (+u.qty || 0) * (u.cost != null ? +u.cost || 0 : +((stockById(u.stockId) || {}).avgCost) || 0), 0);
const stockText = uses => (uses || []).filter(u => stockById(u.stockId)).map(u => { const x = stockById(u.stockId); return `${qtyTxt(u.qty, x.unit)} ${x.name}`; }).join(', ');
async function applyStock(oldU, newU){
  const d = {};
  (oldU || []).forEach(u => { if (u.stockId) d[u.stockId] = (d[u.stockId] || 0) + (+u.qty || 0); });
  (newU || []).forEach(u => { if (u.stockId) d[u.stockId] = (d[u.stockId] || 0) - (+u.qty || 0); });
  for (const [id, x] of Object.entries(d)){ const it = stockById(id); if (it && Math.abs(x) > 1e-9){ const c = cp(it); c.qty = r2((+c.qty || 0) + x); await put('stock', c); } }
}
// os gastos reais guardam o custo do momento
const usesWithCost = (list, mult = 1, prev) => (list || []).filter(m => m.stockId && stockById(m.stockId) && +m.qty > 0).map(m => { const o = (prev || []).find(u => u.stockId === m.stockId); return {stockId:m.stockId, qty:r2(m.qty * mult), cost:o ? +o.cost || 0 : +stockById(m.stockId).avgCost || 0}; });
function stockEditor(px, list){
  const rows = (list || []).map(u => stockEditor.row(px, u)).join('');
  return `<div class="items" id="${px}-stock">${rows}</div><div class="srow-add">${S.stock.length ? `<button type="button" class="btn sm" data-act="add-srow" data-px="${px}">Adicionar material</button>` : '<span class="muted">Ainda não há materiais em stock. Registe-os em Compras → Materiais em stock.</span>'}</div>`;
}
stockEditor.row = (px, u = {}) => { const r = uid(); const opts = [['', '— Material —']].concat([...S.stock].sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(x => [x.id, `${x.name} (${qtyTxt(x.qty, x.unit)})`]));
  return `<div class="srow" data-r="${r}">${F(`${px}-ss-${r}`, 'Material', sel(`${px}-ss-${r}`, opts, u.stockId || ''))}${F(`${px}-sq-${r}`, 'Quantidade', inp(`${px}-sq-${r}`, u.qty ?? 1, 'number', 'min="0" step="any"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover material">✕</button></div>`; };
const readStock = px => [...document.querySelectorAll(`#${px}-stock .srow`)].map(r => ({stockId:val(`${px}-ss-${r.dataset.r}`), qty:r2(numv(`${px}-sq-${r.dataset.r}`))})).filter(u => u.stockId && u.qty > 0);
/* ---------- artigos compostos e passos de acabamento ---------- */
const isArt = x => !!x && x.kind === 'artigo';
const stepsMin = x => (x.steps || []).reduce((a, t) => a + (+t.min || 0), 0);
const costsOf = x => (x.costs || []).reduce((a, c) => a + (+c.eur || 0), 0);
const compsText = it => (it.comps || []).map(c => `${c.qty}× ${c.desc}`).join(', ');
const STEP_SUGG = ['Remover suportes', 'Lixar', 'Primário', 'Pintar', 'Colar', 'Montar', 'Instalar iluminação', 'Verificar'];
function stepsEditor(px, steps){
  return `<div class="items" id="${px}-steps">${(steps || []).map(t => stepsEditor.row(px, t)).join('')}</div><div class="srow-add step-sugg">${STEP_SUGG.map(n => `<button type="button" class="chip" data-act="add-step" data-px="${px}" data-name="${esc(n)}">+ ${esc(n)}</button>`).join('')}<button type="button" class="chip" data-act="add-step" data-px="${px}">+ Outro</button></div>`;
}
stepsEditor.row = (px, t = {}) => { const r = t.id || uid(); return `<div class="srow step-row" data-r="${r}">${F(`${px}-tn-${r}`, 'Passo', inp(`${px}-tn-${r}`, t.name || '', 'text', 'placeholder="ex.: Pintar"'))}${F(`${px}-tm-${r}`, 'Tempo (min)', inp(`${px}-tm-${r}`, t.min ?? 10, 'number', 'min="0" step="1"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover passo">✕</button></div>`; };
const readSteps = px => [...document.querySelectorAll(`#${px}-steps .step-row`)].map(r => ({id:r.dataset.r, name:val(`${px}-tn-${r.dataset.r}`).trim(), min:Math.max(0, Math.round(numv(`${px}-tm-${r.dataset.r}`)))})).filter(t => t.name);
// artigo do catálogo → linha com uma cópia de cada peça que o compõe
function expandArt(p, compFils, qty = 1){
  const comps = (p.comps || []).map(c => { const pp = S.parts.find(x => x.id === c.partId); if (!pp || isArt(pp)) return null;
    return withFils({id:c.id, partId:pp.id, desc:pp.name, ref:pp.ref || '', qty:+c.qty || 1, hours:+pp.hours || 0, laborH:+pp.laborH || 0, changes:+pp.changes || 0, purgeG:pp.purgeG ?? null, mats:cp(pp.mats || []), steps:cp(pp.steps || [])},
      compFils ? compFils(pp, (+c.qty || 1) * qty) : filsOf(pp)); }).filter(Boolean);
  return {kind:'artigo', partId:p.id, desc:p.name, ref:p.ref || '', thumb:p.thumb || '', comps, mats:cp(p.mats || []), steps:cp(p.steps || []), costs:cp(p.costs || []), fixedPrice:p.fixedPrice ?? null, vatRate:p.vatRate ?? null};
}
// variantes de cor de um artigo: [{id, name, note}] (note = cores por peça, para quem imprime)
const variantsOf = p => (p && p.variants || []).filter(v => v && v.name);
const vdesc = it => (it.desc || 'Artigo') + (it.variant && it.variant.name ? ' — ' + it.variant.name : '');
// preço definido no catálogo: peça (price) ou artigo com preço fixo (fixedPrice); no orçamento só o desconto o altera
const fixedOf = it => isArt(it) ? it.fixedPrice : it.price;
const hasFixed = it => { const v = fixedOf(it); return v != null && v !== ''; };
// totais por artigo (gramas e horas de impressão)
const artTotals = it => (it.comps || []).reduce((a, c) => ({g:a.g + sumG(filsOf(c)) * (+c.qty || 0), h:a.h + (+c.hours || 0) * (+c.qty || 0)}), {g:0, h:0});
function calcQuote(q){
  const s = settings();
  const pr = S.printers.find(p => p.id === q.printerId) || {};
  const watts = +pr.watts || 0, wearH = pr.price && pr.life ? pr.price / pr.life : 0;
  const rate = q.laborRate == null || q.laborRate === '' ? s.labor : +q.laborRate || 0;
  const fail = (+q.failure || 0) / 100, mk = 1 + (+q.margin || 0) / 100;
  // custo de uma unidade: peça impressa, ou artigo = soma das peças + materiais + passos + outros custos
  // orçamentos novos: preço da biblioteca de materiais; os anteriores mantêm o preço real das bobines com que foram feitos
  const eurKg = q.priceRef === 'lib' ? matEurKg : f => { const c = f.mat || ''; if (c.startsWith('s:')){ const sp = S.spools.find(x => x.id === c.slice(2)); return sp ? spoolEurKg(sp) : 0; } return s.matPrices[c.slice(2)] ?? matEurKg(f); };
  const unit = it => {
    if (isArt(it)){
      const a = {material:0, purge:0, stockMat:0, other:0, energy:0, machine:0, failure:0, labor:0, g:0, pg:0, h:0};
      (it.comps || []).forEach(c => { const u = unit(c), k = +c.qty || 0; Object.keys(a).forEach(x => { a[x] += (u[x] || 0) * k; }); });
      a.stockMat += stockCostOf(it.mats); a.other += costsOf(it); a.labor += stepsMin(it) / 60 * rate;
      return a;
    }
    const fl = filsOf(it), g = sumG(fl), h = +it.hours || 0;
    const material = fl.reduce((a, f) => a + f.grams / 1000 * eurKg(f), 0), energy = h * watts / 1000 * s.kwh, machine = h * wearH;
    const pg = purgeOf(it), purge = pg / 1000 * (g ? material / g * 1000 : eurKg(fl[0] || ''));
    const stockMat = stockCostOf(it.mats);
    const failure = (material + purge + energy + machine) * fail, labor = ((+it.laborH || 0) + stepsMin(it) / 60) * rate;
    return {material, purge, stockMat, other:0, energy, machine, failure, labor, g, pg, h};
  };
  // modo 'incl' (orçamentos novos): preços com IVA incluído, taxa por artigo; os antigos continuam sem IVA + IVA opcional
  const incl = q.vatMode === 'incl', dv = +s.vat || 0, rateOf = it => incl ? (it.vatRate == null || it.vatRate === '' ? dv : +it.vatRate || 0) : 0;
  const lines = (q.items || []).map(it => {
    const qty = Math.max(0, +it.qty || 0), u = unit(it), vr = rateOf(it), f = 1 + vr / 100;
    const unitCost = u.material + u.purge + u.stockMat + u.other + u.energy + u.machine + u.failure + u.labor, unitPrice = hasFixed(it) ? +fixedOf(it) : unitCost * mk * f;
    const gross = unitPrice * qty, disc = gross * Math.min(100, Math.max(0, +it.disc || 0)) / 100, net = gross - disc, netEx = net / f;
    return {qty, grams:u.g * qty, purgeG:u.pg * qty, purge:u.purge * qty, stockMat:u.stockMat * qty, other:u.other * qty, hours:u.h * qty, material:u.material * qty, energy:u.energy * qty, machine:u.machine * qty, failure:u.failure * qty, labor:u.labor * qty, cost:unitCost * qty, unitCost, unitPrice, gross, disc, net, netEx, vatRate:vr, vat:net - netEx};
  });
  const sum = k => lines.reduce((a, l) => a + l[k], 0);
  const fd = incl ? 1 + dv / 100 : 1;
  const extraLabor = (+q.laborH || 0) * rate, extraLaborPrice = extraLabor * mk * fd, extras = +q.extras || 0;
  const shipping = Math.max(0, +q.shipping || 0), urgPct = Math.max(0, +q.urgPct || 0), urgency = sum('net') * urgPct / 100;
  const cost = sum('cost') + extraLabor + extras;
  const discount = sum('disc'), addOns = extraLaborPrice + extras + shipping + urgency;
  const gross = sum('gross') + addOns;
  let net, vat, total, vatBy = {};
  if (incl){
    total = r2(sum('net') + addOns);
    lines.forEach(l => { vatBy[l.vatRate] = (vatBy[l.vatRate] || 0) + l.vat; });
    vatBy[dv] = (vatBy[dv] || 0) + addOns - addOns / fd;
    Object.keys(vatBy).forEach(k => { vatBy[k] = r2(vatBy[k]); });
    vat = r2(Object.values(vatBy).reduce((a, v) => a + v, 0)); net = r2(total - vat);
  } else {
    net = gross - discount; vat = q.vat ? net * dv / 100 : 0; total = r2(net + vat);
    if (vat) vatBy[dv] = vat;
  }
  const profit = net - cost;
  return {incl, lines, rate, other:sum('other'), purge:sum('purge'), purgeG:sum('purgeG'), stockMat:sum('stockMat'), material:sum('material'), energy:sum('energy'), machine:sum('machine'), failure:sum('failure'), labor:sum('labor') + extraLabor, extraLaborPrice, extras, shipping, urgPct, urgency,
    cost, gross, discount, net, profit, vat, vatBy, total, grams:sum('grams'), hours:sum('hours')};
}
// linhas extra do orçamento (mão de obra, outros custos, portes, urgência) e quadro de totais, iguais no PDF, na página do cliente e no resumo
function quoteExtras(c){
  const r = [];
  if (c.extraLaborPrice > .004) r.push({desc:'Mão de obra adicional', sub:'Preparação, acabamentos ou design', net:c.extraLaborPrice});
  if (c.extras > .004) r.push({desc:'Outros custos', sub:'', net:c.extras});
  if (c.urgency > .004) r.push({desc:`Taxa de urgência (${num(c.urgPct, c.urgPct % 1 ? 1 : 0)}%)`, sub:'Produção com prioridade', net:c.urgency});
  if (c.shipping > .004) r.push({desc:'Portes de envio', sub:'', net:c.shipping});
  return r;
}
function quoteTotals(c, q){
  const t = [];
  if (c.discount > .004){ t.push(['Subtotal', eur(c.gross)]); t.push(['Descontos', '-' + eur(c.discount)]); }
  t.push(['Total sem IVA', eur(c.net)]);
  const rates = Object.keys(c.vatBy || {}).map(Number).filter(k => Math.abs(c.vatBy[k]) > .004).sort((a, b) => b - a);
  if (c.incl || q.vat) (rates.length ? rates : [settings().vat]).forEach(k => t.push([`IVA (${num(k, k % 1 ? 1 : 0)}%)`, eur(c.vatBy[k] || 0)]));
  else t.push(['IVA', 'Não incluído']);
  return {rows:t, label:c.incl || q.vat ? 'Total com IVA' : 'Total'};
}
const monthOf = d => (d || '').slice(0, 7);
function jobsIn(month, printerId){ return S.jobs.filter(j => monthOf(j.date) === month && (!printerId || j.printerId === printerId)); }
function stats(jobs){
  const ok = jobs.filter(j => j.result === 'sucesso').length;
  const jg = j => sumG(usesOf(j));
  const grams = jobs.reduce((a, j) => a + jg(j), 0);
  const hours = jobs.reduce((a, j) => a + (+j.hours || 0), 0);
  const matCost = jobs.reduce((a, j) => a + usesOf(j).reduce((b, u) => b + u.grams / 1000 * spoolEurKg(S.spools.find(s => s.id === u.spoolId)), 0), 0);
  const wasted = jobs.filter(j => j.result === 'falha').reduce((a, j) => a + jg(j), 0);
  return {n: jobs.length, ok, rate: jobs.length ? ok / jobs.length * 100 : 0, grams, hours, matCost, wasted};
}
function alerts(){
  const out = [];
  S.spools.forEach(s => { const [t, c] = spoolStatus(s); if (c !== 'ok') out.push({cls:c, title:`${spoolLabel(s)} (${s.brand || 'sem marca'})`, sub:`${t}: restam ${num(spoolRemain(s))} g`, href:'#bobines'}); });
  S.printers.forEach(p => (p.tasks || []).forEach(t => { const st = taskState(p, t); if (st.cls) out.push({cls:st.cls, title:`${p.name}: ${t.name}`, sub: (st.pct >= 1 ? `Em atraso ${num(-st.left)} ${st.u}` : `Faltam ${num(st.left)} ${st.u}`) + (st.due ? ` (${st.pct >= 1 ? 'era' : 'é'} a ${fmtDate(st.due)})` : '') + (st.either ? ` · ${taskEvery(t)}` : ''), href:'#manutencao'}); }));
  S.quotes.filter(q => q.acceptedOnline && !orderOf(q)).forEach(q => out.push({cls:'ok', title:`Orçamento ${q.number} aceite online`, sub:`Por ${q.acceptedOnline.name} em ${fmtDT(q.acceptedOnline.at)} · falta criar a encomenda`, href:'#orcamentos'}));
  S.quotes.filter(q => q.status === 'enviado').forEach(q => { const r = quoteRemind(q); if (r.due) out.push({cls:'warn', title:`Orçamento ${q.number} · ${clientName(q) || 'sem cliente'} sem resposta`, sub:r.text, href:'#orcamentos', act:'remind-quote', id:q.id, btn:'Lembrar'}); });
  S.quotes.filter(q => q.status === 'enviado' && !quoteRemind(q).due).forEach(q => out.push({cls:'info', title:`Orçamento ${q.number} · ${clientName(q) || 'sem cliente'}`, sub:`Enviado a ${fmtDate(q.sentAt || q.date)}, a aguardar resposta`, href:'#orcamentos'}));
  S.orders.forEach(o => { const s = orderState(o); if (!s.open) return; const dl = o.due ? businessDaysBetween(today(), o.due) : 99;
    if (s.late) out.push({cls:'bad', title:`Encomenda ${o.number} · ${clientName(o) || 'sem cliente'}`, sub:`Prazo ultrapassado (${fmtDate(o.due)}) · ${s.done}/${s.total} unidades feitas`, href:'#encomendas'});
    else if (dl <= 2) out.push({cls:'warn', title:`Encomenda ${o.number} · ${clientName(o) || 'sem cliente'}`, sub:`Entrega ${dl === 0 ? 'hoje' : 'em ' + dl + ' dias úteis'} · ${s.done}/${s.total} unidades feitas`, href:'#encomendas'});
    if (s.toPlan) out.push({cls:'info', title:`Encomenda ${o.number}: ${s.toPlan} unidades por planear`, sub:`Prazo ${fmtDate(o.due)}`, href:'#producao'});
    if (s.status === 'acabamento') out.push({cls:'warn', title:`Encomenda ${o.number}: falta acabamento`, sub:`${s.fin.reduce((a, f) => a + f.n - f.nDone, 0)} passos por fazer (${s.fin.filter(f => !f.complete).map(f => f.it.desc).join(', ')})`, href:'#producao'}); });
  S.orders.forEach(o => {
    const s0 = orderState(o); if (s0.status === 'cancelada') return;
    const mo = orderMoney(o); if (!(mo.total > 0)) return;
    if (mo.due > 0 && (s0.status === 'pronta' || s0.status === 'entregue')) out.push({cls:'warn', title:`Encomenda ${o.number}: faltam ${eur(mo.due)}`, sub:`${clientName(o) || 'Sem cliente'} · ${s0.status === 'entregue' ? 'entregue' : 'pronta'} e ainda não paga na totalidade`, href:'#encomendas'});
    else if (mo.adjDue > 0 && mo.ps.pAdj > 0 && s0.open) out.push({cls:'info', title:`Encomenda ${o.number}: adjudicação por receber`, sub:`${eur(mo.adjDue)} (${pctTxt(mo.ps.pAdj)}) · ${clientName(o) || 'sem cliente'}`, href:'#encomendas'});
    if (s0.status === 'entregue' && !o.invoice) out.push({cls:'info', title:`Encomenda ${o.number} entregue sem fatura`, sub:'Registe o número da fatura na encomenda', href:'#encomendas'});
  });
  S.quotes.filter(q => q.status === 'aceite' && !orderOf(q)).forEach(q => out.push({cls:'info', title:`Orçamento ${q.number} aceite`, sub:'Ainda não foi convertido em encomenda', href:'#encomendas'}));
  S.stock.filter(stockLow).forEach(x => out.push({cls:(+x.qty || 0) <= 0 ? 'bad' : 'warn', title:`${x.name} (${x.category || 'material'})`, sub:`Stock baixo: ${qtyTxt(x.qty, x.unit)} (mínimo ${qtyTxt(x.min, x.unit)})`, href:'#compras'}));
  if (S.quotes.length + S.parts.length + S.spools.length + S.jobs.length > 0){
    const age = backupAge();
    if (age === null || age > 7) out.push({cls:age === null || age > 14 ? 'warn' : 'info', title:'Cópia de segurança dos dados', sub:age === null ? 'Ainda não descarregou nenhuma cópia' : `A última cópia foi há ${age} dias`, href:'#definicoes'});
  }
  S.purchases.filter(p => p.status !== 'recebida' && p.date && p.date <= addDaysStr(today(), -7)).forEach(p => out.push({cls:'info', title:`Compra ${p.number} por receber`, sub:`${p.supplier || 'Sem fornecedor'} · encomendada a ${fmtDate(p.date)}`, href:'#compras'}));
  S.parts.filter(isArt).filter(forSale).forEach(p => { const ls = licenseState(p); if (ls.bad.length) out.push({cls:'bad', title:`Licença não comercial: ${p.name}`, sub:`${ls.bad.map(x => x.name).join(', ')} — não pode ser vendido sem autorização do autor`, href:'#pecas', act:'edit-part', id:p.id, btn:'Ver'}); });
  dryDue().forEach(({sp, plans}) => out.push({cls:'warn', title:`Secar a bobine ${sp.serial || ''} (${sp.material})`, sub:`${dryText(sp)} · ${plans.length} impressão(ões) planeada(s) nas próximas 48 h`, href:'#bobines', act:'spool-dried', id:sp.id, btn:'Sequei'}));
  S.claims.filter(c => c.status !== 'resolvida').forEach(c => out.push({cls:'warn', title:`Reclamação ${c.number} por resolver`, sub:`${CKIND[c.kind] || ''} · ${CACT[c.action] || ''}`, href:'#encomendas', act:'edit-claim', id:c.id, btn:'Abrir'}));
  S.leads.filter(l => l.kind === 'empresa' && l.nextDate && l.nextDate <= today() && !['ganho', 'perdido'].includes(l.stage)).forEach(l => out.push({cls:'info', title:`Contactar ${l.company || l.name}`, sub:l.nextAction || 'Brindes para empresa', href:'#clientes', act:'edit-lead', id:l.id, btn:'Abrir'}));
  lowMargins().forEach(x => out.push({cls:'warn', title:`Margem baixa: ${x.p.name} (${num(x.m, 0)}%)`, sub:`Custo ${eur(x.cost)}${x.rose > .01 ? ` (subiu ${eur(x.rose)})` : ''} · preço ${eur(x.p.fixedPrice)} · sugerido ${eur(x.sugg)} para ficar acima de ${num(x.min)}%`, href:'#pecas', act:'fix-price', id:x.p.id, btn:`Usar ${eur(x.sugg)}`}));
  stockRows().filter(r => r.low).forEach(r => out.push({cls:'warn', title:`Stock baixo: ${r.name}`, sub:`${r.qty} em stock${r.prod ? ` + ${r.prod} em produção` : ''} · mínimo ${r.min}`, href:'#stock', act:'restock', id:r.p.id, btn:`Repor ${r.need}`, extra:`data-v="${r.vid}" data-n="${r.need}"`}));
  stockOrders().filter(o => orderState(o).status === 'pronta').forEach(o => out.push({cls:'info', title:`${o.number} pronta: dar entrada no stock`, sub:(o.items || []).map(i => `${i.qty} × ${i.desc}`).join(', '), href:'#stock', act:'stock-in', id:o.id, btn:'Dar entrada'}));
  S.orders.filter(o => !isInternal(o) && !o.closed && orderState(o).status === 'pronta' && !(o.notices || []).some(n => n.kind === 'pronta' || n.kind === 'enviada')).forEach(o => out.push({cls:'info', title:`Encomenda ${o.number} pronta · ${clientName(o) || 'sem cliente'}`, sub:'Ainda não avisou o cliente.', href:'#encomendas', act:'notify-order', id:o.id, btn:'Avisar'}));
  const lateLim = Date.now() - 30 * 60e3;
  S.plan.filter(p => p.status === 'planeada' && p.start && new Date(p.start) < lateLim).forEach(p => out.push({cls:'warn', title:`Impressão atrasada: ${p.desc}`, sub:`Devia ter começado ${fmtDT(p.start)} · ${(S.printers.find(x => x.id === p.printerId) || {}).name || ''}`, href:'#producao'}));
  const rank = {bad:0, warn:1, info:2};
  return out.sort((a, b) => rank[a.cls] - rank[b.cls]);
}

/* ---------- navegação ---------- */
const ICONS = {
  painel:'<path d="M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z"/>',
  hoje:'<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>',
  orcamentos:'<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h8M9 17h5"/>',
  bobines:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>',
  manutencao:'<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  relatorios:'<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  encomendas:'<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10M7.5 5l9 4"/>',
  producao:'<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4M7 13h5M7 17h9"/>',
  compras:'<path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 8H6"/><circle cx="10" cy="20.5" r="1.3"/><circle cx="17" cy="20.5" r="1.3"/>',
  pecas:'<path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/>',
  clientes:'<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 0 1 0 8M22 21c0-3-2-5-4-5.6"/>',
  venda:'<path d="M4 4h16v4H4zM5 8v12h14V8M9 12h6"/>',
  feiras:'<path d="M3 10h18l-2-6H5zM4 10v10h16V10M9 20v-5h6v5"/><path d="M3 10c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3s3-1.3 3-3"/>',
  stock:'<path d="M3 21V9l9-6 9 6v12"/><path d="M7 21v-6h10v6M7 18h10"/>',
  definicoes:'<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>'
};
const VIEWS = [['painel','Painel'],['hoje','Hoje'],['orcamentos','Orçamentos'],['encomendas','Encomendas'],['venda','Venda rápida'],['feiras','Feiras'],['producao','Produção'],['pecas','Peças'],['stock','Artigos prontos'],['clientes','Clientes'],['bobines','Bobines'],['compras','Compras'],['manutencao','Impressoras'],['relatorios','Relatórios'],['definicoes','Definições']];
const current = () => { const h = location.hash.slice(1); return VIEWS.some(v => v[0] === h) || h === 'oficina' ? h : 'painel'; };

function renderNav(){
  const v = current(), a = loaded ? alerts() : [];
  const cnt = {bobines: a.filter(x => x.href === '#bobines').length, manutencao: a.filter(x => x.href === '#manutencao').length, encomendas: a.filter(x => x.href === '#encomendas' && x.cls !== 'info').length, producao: a.filter(x => x.href === '#producao').length, stock: a.filter(x => x.href === '#stock' && x.cls !== 'info').length, compras: a.filter(x => x.href === '#compras' && x.cls !== 'info').length, definicoes: a.filter(x => x.href === '#definicoes' && x.cls !== 'info').length};
  $('#nav').innerHTML = VIEWS.map(([k, l]) => `<a href="#${k}" ${k === v ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>${l}${cnt[k] ? `<span class="count">${cnt[k]}</span>` : ''}</a>`).join('');
  $('#storeNote').innerHTML = ME ? `<span class="who">${esc(ME.email)}</span><span class="conn ${online ? 'on' : 'off'}">${online ? 'Ligado' : 'Sem ligação'}</span>${(n => n ? `<span class="conn off">${n} por enviar</span>` : '')(WS ? outbox().length : 0)}<button type="button" class="linkbtn2" data-act="logout">Terminar sessão</button>` : '';
}

function render(){
  renderNav();
  if (!loaded){ $('#view').innerHTML = '<div class="loading">A carregar dados…</div>'; return; }
  // link do código QR de uma bobine: #bobine=ID
  const ol = /^#encomenda=(.+)$/.exec(location.hash);
  if (ol){ history.replaceState(null, '', '#encomendas'); renderNav(); const o = S.orders.find(x => x.id === decodeURIComponent(ol[1])); setTimeout(() => o ? orderForm(o) : toast('Esta encomenda já não existe.'), 0); }
  const dl = /^#bobine=(.+)$/.exec(location.hash);
  if (dl){ history.replaceState(null, '', '#bobines'); renderNav(); const sp = S.spools.find(x => x.id === decodeURIComponent(dl[1])); setTimeout(() => sp ? spoolDlg(sp) : toast('Esta bobine já não existe.'), 0); }
  const v = current();
  if (v !== 'oficina' && document.body.classList.contains('kiosk')){ document.body.classList.remove('kiosk'); kioskWake(false); clearInterval(kioskT); }
  const html = ({hoje:vToday, oficina:vKiosk, painel:vPainel, orcamentos:vQuotes, encomendas:vOrders, venda:vSale, feiras:vFairs, stock:vStock, producao:vProduction, pecas:vParts, clientes:vClients, bobines:vSpools, compras:vPurchases, manutencao:vPrinters, relatorios:vReports, definicoes:vSettings})[v]();
  const banner = online ? '' : v === 'venda' ? '<div class="banner">Sem ligação à internet. Pode continuar a vender: as vendas e o fecho de caixa ficam guardados neste aparelho e são enviados quando voltar a haver rede.</div>' : '<div class="banner">Sem ligação à internet. Está a ver os dados guardados neste aparelho; as alterações só são possíveis com ligação (exceto a venda rápida).</div>';
  $('#view').innerHTML = banner + html;
  if (v === 'definicoes'){ renderTeam(); renderPushBox(); }
}

/* ---------- vistas ---------- */
const st = {month: today().slice(0,7), repPrinter:'', spoolMat:'', spoolStatus:'', qStatus:'', partQ:'', partClient:'', clientQ:'', oFilter:'curso', gDays:3, cTab:'compras', pFilter:''};

function kpiRow(s){
  return `<div class="kpis">
    <div class="kpi"><span class="label">Impressões</span><span class="val">${s.n}</span><span class="sub">${s.n - s.ok} falhada${s.n - s.ok === 1 ? '' : 's'}</span></div>
    <div class="kpi"><span class="label">Taxa de sucesso</span><span class="val">${s.n ? num(s.rate) + '%' : '—'}</span><span class="sub">${s.ok} concluídas</span></div>
    <div class="kpi"><span class="label">Tempo de impressão</span><span class="val">${hm(s.hours)}</span><span class="sub">horas de máquina</span></div>
    <div class="kpi"><span class="label">Filamento usado</span><span class="val">${num(s.grams / 1000, 2)} kg</span><span class="sub">${eur(s.matCost)} em material</span></div>
  </div>`;
}

function vPainel(){
  const m = today().slice(0, 7), s = stats(jobsIn(m)), a = alerts();
  const monthName = new Date(m + '-15').toLocaleDateString('pt-PT', {month:'long', year:'numeric'});
  const accepted = S.quotes.filter(q => q.status === 'aceite' && monthOf(q.date) === m).reduce((x, q) => x + calcQuote(q).total, 0);
  const recent = [...S.jobs].sort((x, y) => (y.date || '').localeCompare(x.date || '')).slice(0, 6);
  const noData = !S.spools.length && !S.printers.length && !S.jobs.length && !S.quotes.length;
  return `<div class="head"><div><div class="eyebrow">${esc(monthName)}</div><h1>Painel</h1><p>Orçamentos aceites este mês: <b class="num">${eur(accepted)}</b> · por receber: <b class="num">${eur(S.orders.filter(o => orderState(o).status !== 'cancelada').reduce((x, o) => x + orderMoney(o).due, 0))}</b>${(r => (settings().fixedCosts || []).length || r.nSales ? ` · resultado do mês: <b class="num ${r.net < 0 ? 'neg-txt' : ''}">${eur(r.net)}</b>` : '')(monthResult(today().slice(0, 7)))}</p></div>
    <div class="actions"><button class="btn" data-act="new-job">Registar impressão</button><button class="btn primary" data-act="new-quote">Novo orçamento</button></div></div>
    ${noData ? `<div class="empty"><b>Ainda não há dados.</b><span>Comece por adicionar as suas impressoras e bobines; depois registe impressões e crie orçamentos.</span><div class="actions"><button class="btn" data-act="new-printer">Adicionar impressora</button><button class="btn" data-act="new-spool">Adicionar bobine</button><button class="btn ghost" data-act="sample">Carregar dados de exemplo</button></div></div>` : ''}
    ${kpiRow(s)}
    <div class="cols">
      <section class="panel"><div class="panel-h"><h2>Requer atenção</h2><span class="muted">${a.length} ${a.length === 1 ? 'item' : 'itens'}</span></div>
        ${a.length ? `<ul class="alerts">${a.map(x => `<li><span class="pill ${x.cls}">${x.cls === 'bad' ? 'Urgente' : x.cls === 'warn' ? 'Em breve' : 'Pendente'}</span><div class="txt">${esc(x.title)}<small>${esc(x.sub)}</small></div>${x.act ? `<button class="btn ghost sm" data-act="${x.act}" data-id="${x.id}" ${x.extra || ''}>${x.btn || 'Ver'}</button>` : `<a class="btn ghost sm" href="${x.href}">Ver</a>`}</li>`).join('')}</ul>` : '<div class="empty">Tudo em dia: sem bobines em falta nem manutenções por fazer.</div>'}
      </section>
      <section class="panel"><div class="panel-h"><h2>Próximas campanhas</h2><a class="btn ghost sm" href="#hoje">Hoje</a></div>${campaignsHtml(3)}</section>
      <section class="panel"><div class="panel-h"><h2>Últimas impressões</h2><a class="btn ghost sm" href="#relatorios">Relatórios</a></div>
        ${recent.length ? `<ul class="alerts">${recent.map(j => `<li><span class="pill ${j.result === 'sucesso' ? 'ok' : 'bad'}">${j.result === 'sucesso' ? 'OK' : 'Falha'}</span><div class="txt">${esc(j.name)}<small>${fmtDate(j.date)} · ${hm(j.hours)} · ${num(j.grams)} g</small></div></li>`).join('')}</ul>` : '<div class="empty">Ainda não registou impressões.</div>'}
      </section>
    </div>`;
}

function vSpools(){
  const mats = [...new Set(S.spools.map(s => s.material))].sort();
  let list = S.spools.filter(s => (!st.spoolMat || s.material === st.spoolMat) && (!st.spoolStatus || spoolStatus(s)[1] === st.spoolStatus));
  list.sort((a, b) => spoolRemain(a) / (a.weight || 1) - spoolRemain(b) / (b.weight || 1));
  const stockKg = S.spools.reduce((a, s) => a + spoolRemain(s), 0) / 1000;
  const stockVal = S.spools.reduce((a, s) => a + spoolRemain(s) / 1000 * spoolEurKg(s), 0);
  const chip = (k, v, l) => `<button class="chip" data-act="filter" data-k="${k}" data-v="${esc(v)}" aria-pressed="${st[k] === v}">${esc(l)}</button>`;
  return `<div class="head"><div><div class="eyebrow">Controlo de filamento</div><h1>Bobines</h1><p><span class="num">${num(stockKg, 2)} kg</span> em stock · valor <span class="num">${eur(stockVal)}</span> · ${S.spools.length} bobines</p></div>
    <div class="actions">${S.spools.length ? `<button class="btn" data-act="scan-spool">${SCAN_ICON} Ler código</button><button class="btn" data-act="labels">Etiquetas</button>` : ''}<button class="btn primary" data-act="new-spool">Nova bobine</button></div></div>
    <div class="chips">${chip('spoolMat', '', 'Todos os materiais')}${mats.map(m => chip('spoolMat', m, m)).join('')}
      <span style="width:12px"></span>${chip('spoolStatus', '', 'Todas')}${chip('spoolStatus', 'warn', 'Stock baixo')}${chip('spoolStatus', 'bad', 'Esgotadas')}</div>
    ${list.length ? `<div class="grid">${list.map(spoolCard).join('')}</div>` : `<div class="empty">${S.spools.length ? 'Nenhuma bobine com estes filtros.' : 'Ainda não registou bobines.'}<button class="btn" data-act="new-spool">Adicionar bobine</button></div>`}`;
}
function spoolCard(s){
  const pct = s.weight ? Math.min(1, spoolRemain(s) / s.weight) : 0, C = 2 * Math.PI * 30;
  const [t, c] = spoolStatus(s), rsv = reservations().sp[s.id] || 0;
  return `<article class="spool ${c === 'bad' ? 'out' : ''}">
    <div class="spool-top">
      <div class="ring"><svg viewBox="0 0 72 72"><circle cx="36" cy="36" r="30" fill="none" stroke="var(--sunk)" stroke-width="9"/><circle cx="36" cy="36" r="30" fill="none" stroke="${esc(s.hex || '#888')}" stroke-width="9" stroke-dasharray="${C * pct} ${C}"/><circle cx="36" cy="36" r="25.5" fill="none" stroke="var(--line)" stroke-width="1"/><circle cx="36" cy="36" r="34.5" fill="none" stroke="var(--line)" stroke-width="1"/></svg><span>${num(pct * 100)}%</span></div>
      <div class="spool-id"><span class="serial">${esc(s.serial || '')}</span><b>${esc(spoolLabel(s))}</b><small>${esc(s.brand || 'Sem marca')}${s.diameter ? ' · ' + esc(s.diameter) + ' mm' : ''}</small><span class="pill ${c}">${t}</span>${needsDry(s) ? ` <span class="pill warn" title="${esc(dryText(s))}">secar</span>` : ''}</div>
    </div>
    <dl class="meta"><dt>Restante</dt><dd>${num(spoolRemain(s))} / ${num(s.weight)} g</dd>${rsv ? `<dt>Reservado</dt><dd class="${rsv > spoolRemain(s) + .5 ? 'neg-txt' : ''}">${num(rsv)} g na fila${rsv > spoolRemain(s) + .5 ? ' · não chega' : ''}</dd>` : ''}<dt>Preço</dt><dd>${eur(s.price)} · ${eur(spoolEurKg(s))}/kg</dd><dt>Comprada</dt><dd>${fmtDate(s.bought)}</dd>${s.purchaseNumber ? `<dt>Compra</dt><dd>${esc(s.purchaseNumber)}${s.supplier ? ' · ' + esc(s.supplier) : ''}</dd>` : ''}${s.location ? `<dt>Local</dt><dd>${esc(s.location)}</dd>` : ''}</dl>
    <div class="card-foot"><button class="btn ghost sm" data-act="weigh" data-id="${s.id}">Pesar</button>${dryMats().some(x => String(s.material || '').toUpperCase().startsWith(x)) ? `<button class="btn ghost sm" data-act="spool-dried" data-id="${s.id}" title="${esc(dryText(s))}">Sequei</button>` : ''}<button class="btn ghost sm" data-act="labels" data-id="${s.id}">Etiqueta</button><button class="btn ghost sm" data-act="edit-spool" data-id="${s.id}">Editar</button><button class="btn ghost sm danger" data-act="del" data-col="spools" data-id="${s.id}">Eliminar</button></div>
  </article>`;
}

function vPrinters(){
  const hist = [...S.maint].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const yr = today().slice(0, 4), costYr = S.maint.filter(m => (m.date || '').startsWith(yr)).reduce((a, m) => a + (+m.cost || 0), 0);
  const pname = id => (S.printers.find(p => p.id === id) || {}).name || '—';
  return `<div class="head"><div><div class="eyebrow">Manutenção</div><h1>Impressoras</h1><p>${S.printers.length} impressoras · manutenção em ${yr}: <span class="num">${eur(costYr)}</span></p></div>
    <div class="actions"><button class="btn" data-act="new-maint">Registar manutenção</button><button class="btn primary" data-act="new-printer">Nova impressora</button></div></div>
    ${S.printers.length ? `<div class="printers">${S.printers.map(printerCard).join('')}</div>` : '<div class="empty">Ainda não registou impressoras.<button class="btn" data-act="new-printer">Adicionar impressora</button></div>'}
    <section class="panel"><div class="panel-h"><h2>Histórico de manutenção</h2></div>
    ${hist.length ? `<div class="tbl-wrap"><table><thead><tr><th>Data</th><th>Impressora</th><th>Intervenção</th><th class="r">Horas</th><th class="r">Custo</th><th>Notas</th><th></th></tr></thead><tbody>
      ${hist.map(m => `<tr><td>${fmtDate(m.date)}</td><td>${esc(pname(m.printerId))}</td><td>${esc(m.task)}</td><td class="r num">${num(m.hoursAt)}</td><td class="r num">${eur(m.cost)}</td><td class="muted">${esc(m.notes)}</td><td class="r"><button class="btn ghost sm danger" data-act="del" data-col="maint" data-id="${m.id}">Eliminar</button></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Sem intervenções registadas.</div>'}</section>`;
}
function printerCard(p){
  const sCls = {ativa:'ok', manutencao:'warn', parada:'bad'}[p.status] || '';
  const sTxt = {ativa:'Ativa', manutencao:'Em manutenção', parada:'Parada'}[p.status] || p.status;
  return `<article class="printer">
    <div class="printer-h"><div><h3>${esc(p.name)}</h3><small>${esc(p.model || '')}${p.watts ? ' · ' + num(p.watts) + ' W' : ''}</small></div><span class="pill ${sCls}">${esc(sTxt)}</span></div>
    <div class="odo">${num(p.hours, 1)} <small>horas de impressão</small></div>
    <div class="tasks">${(p.tasks || []).map(t => { const s = taskState(p, t); return `<div class="task"><span class="nm">${esc(t.name)}</span><span class="hh" title="${esc(taskEvery(t))}">${s.parts.map(x => `${num(Math.max(0, x.since))} / ${num(x.iv)} ${x.u}${x.due ? ` (${new Date(x.due + 'T12:00').toLocaleDateString('pt-PT', {day:'2-digit', month:'2-digit'})})` : ''}`).join(' · ')}</span><div class="bar"><i class="${s.cls}" style="width:${Math.min(100, Math.max(0, s.pct * 100))}%"></i></div></div>`; }).join('') || '<span class="muted">Sem plano de manutenção.</span>'}</div>
    <div class="card-foot"><button class="btn ghost sm" data-act="new-maint" data-id="${p.id}">Registar manutenção</button><button class="btn ghost sm" data-act="edit-printer" data-id="${p.id}">Editar</button><button class="btn ghost sm danger" data-act="del" data-col="printers" data-id="${p.id}">Eliminar</button></div>
  </article>`;
}

function vQuotes(){
  const list = S.quotes.filter(q => !st.qStatus || q.status === st.qStatus).sort((a, b) => (b.number || '').localeCompare(a.number || ''));
  const pend = S.quotes.filter(q => q.status === 'enviado').reduce((a, q) => a + calcQuote(q).total, 0);
  const chip = (v, l) => `<button class="chip" data-act="filter" data-k="qStatus" data-v="${v}" aria-pressed="${st.qStatus === v}">${l}</button>`;
  return `<div class="head"><div><div class="eyebrow">Vendas</div><h1>Orçamentos</h1><p>A aguardar resposta: <span class="num">${eur(pend)}</span></p></div>
    <div class="actions"><button class="btn primary" data-act="new-quote">Novo orçamento</button></div></div>
    <div class="chips">${chip('', 'Todos')}${Object.entries(QSTATUS).map(([k, [l]]) => chip(k, l)).join('')}</div>
    ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Cliente</th><th>Data</th><th>Peças</th><th class="r">Filamento</th><th class="r">Tempo</th><th class="r">Total</th><th>Estado</th><th>Encomenda</th></tr></thead><tbody>
      ${list.map(q => { const c = calcQuote(q), [l, cls] = QSTATUS[q.status] || ['—', '']; return `<tr class="click" data-act="edit-quote" data-id="${q.id}" tabindex="0"><td class="num">${esc(q.number)}</td><td>${esc(clientName(q) || '—')}</td><td>${fmtDate(q.date)}</td><td class="muted">${esc((q.items || []).map(i => i.desc).filter(Boolean).join(', ') || '—')}</td><td class="r num">${num(c.grams)} g</td><td class="r num">${hm(c.hours)}</td><td class="r num"><b>${eur(c.total)}</b></td><td><span class="pill ${cls}">${l}</span>${q.acceptedOnline ? '<small class="muted" style="display:block">online</small>' : q.share ? '<small class="muted" style="display:block">link enviado</small>' : ''}</td><td style="white-space:nowrap">${downloads ? `<button class="btn ghost sm" data-act="quote-pdf-id" data-id="${q.id}">PDF</button>` : ''}${orderOf(q) ? `<span class="mono">${esc(orderOf(q).number)}</span>` : q.status === 'aceite' ? `<button class="btn sm" data-act="convert" data-id="${q.id}">Converter</button>` : ''}</td></tr>`; }).join('')}
    </tbody></table></div>` : `<div class="empty">${S.quotes.length ? 'Nenhum orçamento com este estado.' : 'Ainda não criou orçamentos.'}<button class="btn" data-act="new-quote">Criar orçamento</button></div>`}`;
}

function vReports(){
  const jobs = jobsIn(st.month, st.repPrinter).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const s = stats(jobs);
  const byMat = {}; jobs.forEach(j => usesOf(j).forEach(u => { const sp = S.spools.find(x => x.id === u.spoolId); const m = sp ? sp.material : 'Outro'; byMat[m] = (byMat[m] || 0) + u.grams; }));
  const byPr = {}; jobs.forEach(j => { const p = S.printers.find(x => x.id === j.printerId); const n = p ? p.name : '—'; byPr[n] = (byPr[n] || 0) + (+j.hours || 0); });
  const bars = (obj, fmt, color) => { const e = Object.entries(obj).sort((a, b) => b[1] - a[1]), mx = Math.max(1, ...e.map(x => x[1])); return e.length ? `<div class="hbars">${e.map(([k, v]) => `<div class="hb"><span>${esc(k)}</span><div class="track"><i style="width:${v / mx * 100}%;${color ? `background:${color(k)}` : ''}"></i></div><span class="v">${fmt(v)}</span></div>`).join('')}</div>` : '<div class="empty">Sem dados neste período.</div>'; };
  const pn = id => (S.printers.find(p => p.id === id) || {}).name || '—';
  const sn = id => { const sp = S.spools.find(x => x.id === id); return sp ? spoolLabel(sp) : '—'; };
  return `<div class="head"><div><div class="eyebrow">Produção</div><h1>Relatórios</h1><p>${s.wasted ? `Filamento perdido em falhas: <span class="num">${num(s.wasted)} g</span>` : 'Sem filamento perdido em falhas neste período.'}</p></div>
    <div class="actions">${downloads ? '<button class="btn" data-act="csv">Exportar CSV</button>' : ''}<button class="btn primary" data-act="new-job">Registar impressão</button></div></div>
    <div class="filters"><div class="field"><label for="f-month">Mês</label><input type="month" id="f-month" value="${st.month}"></div>
      <div class="field"><label for="f-printer">Impressora</label><select id="f-printer"><option value="">Todas</option>${S.printers.map(p => `<option value="${p.id}" ${st.repPrinter === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
    ${kpiRow(s)}
    <div class="cols">
      <section class="panel"><h2>Filamento por material</h2>${bars(byMat, v => num(v) + ' g', k => MAT_COLORS[k] || MAT_COLORS.Outro)}</section>
      <section class="panel"><h2>Horas por impressora</h2>${bars(byPr, v => hm(v))}</section>
    </div>
    ${jobs.length ? `<div class="tbl-wrap"><table><thead><tr><th>Data</th><th>Peça</th><th>Cliente</th><th>Impressora</th><th>Filamento</th><th class="r">Gramas</th><th class="r">Tempo</th><th>Resultado</th><th></th></tr></thead><tbody>
      ${jobs.map(j => `<tr><td>${fmtDate(j.date)}</td><td>${esc(j.name)}${j.notes ? `<br><small class="muted">${esc(j.notes)}</small>` : ''}</td><td>${esc(clientName(j) || '—')}</td><td>${esc(pn(j.printerId))}</td><td>${usesOf(j).map(u => `<span class="usel">${swatch(spoolHex(u.spoolId))}${esc(sn(u.spoolId) || 'Sem bobine')}${usesOf(j).length > 1 ? ` <small class="muted num">${num(u.grams)} g</small>` : ''}</span>`).join('') || '—'}</td><td class="r num">${num(sumG(usesOf(j)))}</td><td class="r num">${hm(j.hours)}</td><td><span class="pill ${j.result === 'sucesso' ? 'ok' : 'bad'}">${j.result === 'sucesso' ? 'Sucesso' : 'Falha'}</span>${j.result === 'falha' && j.reason ? `<br><small class="muted">${esc(j.reason)}</small>` : ''}</td><td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-act="edit-job" data-id="${j.id}">Editar</button><button class="btn ghost sm danger" data-act="del" data-col="jobs" data-id="${j.id}">Eliminar</button></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Sem impressões registadas neste período.<button class="btn" data-act="new-job">Registar impressão</button></div>'}
    ${profitTable(st.month)}
    ${failPanel(jobs)}
    ${monthResultPanel(st.month)}
    ${profitByPanels()}
    ${salesPanel()}
    ${sourcesPanel()}
    ${claimsReport()}`;
}

function libRow(m = {}){
  const r = m.id || uid(), n = S.parts.filter(p => filsOf(p).some(f => f.mat === 'm:' + r)).length;
  return `<div class="srow lib-row" data-r="${esc(r)}">${F('lib-n-' + r, 'Material', inp('lib-n-' + r, m.name || '', 'text', 'placeholder="ex.: PLA Seda"'))}${F('lib-t-' + r, 'Tipo', sel('lib-t-' + r, baseTypes().map(t => [t, t]), m.type || 'PLA'))}${F('lib-e-' + r, '€/kg', inp('lib-e-' + r, m.eurKg ?? 20, 'number', 'min="0" step="0.5"'))}<span class="lib-use muted">${n ? `${n} peça${n === 1 ? '' : 's'}` : ''}</span><button type="button" class="btn ghost" data-act="lib-rm" aria-label="Remover material">✕</button></div>`;
}
const readLib = () => [...document.querySelectorAll('#lib-rows .lib-row')].map(r => ({id:r.dataset.r, name:val('lib-n-' + r.dataset.r).trim(), type:val('lib-t-' + r.dataset.r), eurKg:r2(numv('lib-e-' + r.dataset.r))}));
function vSettings(){
  const s = settings();
  return `<div class="head"><div><div class="eyebrow">Configuração</div><h1>Definições</h1><p>Estes valores entram no cálculo de todos os orçamentos.</p></div></div>
  <form class="panel" id="settings-form">
    <h2>Empresa e custos</h2>
    <div class="row">
      <div class="field"><label for="s-company">Nome da empresa</label><input id="s-company" value="${esc(s.company)}"></div>
      <div class="field"><label for="s-kwh">Eletricidade (€/kWh)</label><input id="s-kwh" type="number" step="0.001" min="0" value="${s.kwh}"></div>
      <div class="field"><label for="s-labor">Mão de obra (€/hora)</label><input id="s-labor" type="number" step="0.5" min="0" value="${s.labor}"></div>
    </div>
    <div class="row">
      <div class="field"><label for="s-margin">Margem de lucro por defeito (%)</label><input id="s-margin" type="number" step="1" min="0" value="${s.margin}"></div>
      <div class="field"><label for="s-failure">Margem para falhas (%)</label><input id="s-failure" type="number" step="1" min="0" value="${s.failure}"><span class="hint">Aplicada a material, energia e desgaste.</span></div>
      <div class="field"><label for="s-vat">Taxa de IVA por omissão (%)</label><input id="s-vat" type="number" step="1" min="0" value="${s.vat}"></div>
      <div class="field"><label for="s-low">Alerta de stock baixo (g)</label><input id="s-low" type="number" step="10" min="0" value="${s.low}"></div>
      <div class="field"><label for="s-delivery">Prazo de entrega por defeito (dias úteis)</label><input id="s-delivery" type="number" step="1" min="0" value="${s.delivery}"></div>
      <div class="field"><label for="s-minmargin">Margem mínima dos artigos de preço fixo (%)</label><input id="s-minmargin" type="number" step="1" min="0" max="90" value="${s.minMargin ?? 25}"><span class="hint">Sobre o preço sem IVA. Abaixo disto, o Painel avisa e sugere um preço novo.</span></div>
      <div class="field"><label for="s-remind">Lembrar orçamentos sem resposta após (dias)</label><input id="s-remind" type="number" step="1" min="1" value="${s.remindDays ?? 5}"></div>
      <div class="field"><label for="s-payadj">Pagamento na adjudicação por defeito (%)</label><input id="s-payadj" type="number" step="1" min="0" max="100" value="${s.payAdj}"><span class="hint">O resto paga-se na entrega.</span></div>
    </div>
    <h2>Custos fixos</h2>
    <p class="muted" style="margin:0">Despesas que existem mesmo sem vendas (renda, eletricidade base, internet, programas, seguros, contabilidade, quotas). Entram no "Resultado do mês" dos Relatórios.</p>
    ${fixedCostsEditor(s.fixedCosts)}
    <h2>Venda rápida: extras</h2>
    <p class="muted" style="margin:0">Botões rápidos na caixa (embrulho de oferta, cartão, saco…). Se gastarem um material do stock, ele é descontado.</p>
    ${posExtrasEditor(s.posExtras)}
    <h2>Portes de envio</h2>
    <p class="muted" style="margin:0">Escalões por peso para sugerir os portes no orçamento (peso das peças + embalagem). <b>Os valores iniciais são exemplos</b>: atualize com a tabela da sua transportadora.</p>
    ${shipRatesEditor(s.shipRates)}
    <div class="row"><div class="field"><label for="s-packg">Peso da embalagem (g)</label><input id="s-packg" type="number" min="0" step="10" value="${s.packG ?? 150}"></div></div>
    <h2>Secagem do filamento</h2>
    <div class="row"><div class="field" style="flex:2"><label for="s-drymats">Materiais que precisam de secar</label><input id="s-drymats" value="${esc((s.dryMats || DRY_DEF).join(', '))}"></div><div class="field"><label for="s-drydays">Secar de novo depois de (dias)</label><input id="s-drydays" type="number" min="1" step="1" value="${s.dryDays ?? 10}"></div></div>
    <h2>Calendário de campanhas</h2>
    <div class="row"><div class="field"><label for="s-camplead">Avisar com antecedência (dias)</label><input id="s-camplead" type="number" min="1" step="1" value="${s.campLead ?? 30}"></div></div>
    <div class="field"><label>Datas a acompanhar</label><div class="lb-list">${campaignsOf(+today().slice(0, 4)).filter(c => !c.custom).concat(campaignsOf(+today().slice(0, 4)).length ? [] : []).map(c => c).concat([]).map(c => `<label class="check"><input type="checkbox" data-camp="${c.id}" ${(s.campOff || []).includes(c.id) ? '' : 'checked'}> ${esc(c.name)}</label>`).join('')}${(s.campOff || []).map(id => `<label class="check"><input type="checkbox" data-camp="${id}"> ${esc(({namorados:'Dia dos Namorados', carnaval:'Carnaval', pai:'Dia do Pai', pascoa:'Páscoa', mae:'Dia da Mãe', crianca:'Dia da Criança', santos:'Santos Populares', avos:'Dia dos Avós', aulas:'Regresso às aulas', halloween:'Halloween', blackfriday:'Black Friday', natal:'Natal'})[id] || id)}</label>`).join('')}</div></div>
    <div class="field"><label for="s-camps">Outras datas (uma por linha: dia/mês nome)</label><textarea id="s-camps" placeholder="ex.: 08/03 Dia da Mulher">${esc((s.campaigns || []).map(c => `${c.md.slice(3)}/${c.md.slice(0, 2)} ${c.name}`).join('\n'))}</textarea></div>
    <h2>Notificações neste aparelho</h2>
    <p class="muted" style="margin:0">Avisos no telemóvel ou no computador, mesmo com a app fechada. Cada aparelho ativa as suas. No iPhone/iPad a app tem de estar instalada no ecrã principal.</p>
    <div id="push-box"><p class="muted">A verificar…</p></div>
    <h2>Multicor e embalagem</h2>
    <div class="row"><div class="field"><label for="s-purge">Purga por troca de cor (g)</label><input id="s-purge" type="number" step="0.1" min="0" value="${s.purgeG}"><span class="hint">Valor por defeito nas peças novas com várias cores.</span></div></div>
    <div class="field"><label>Embalagem por defeito em cada encomenda</label>${stockEditor('sp', s.packs || [])}<span class="hint">Copiada para cada encomenda nova; é descontada do stock na entrega.</span></div>
    <h2>Horário da oficina</h2>
    <p class="muted" style="margin:0">O planeamento só marca o início de impressões quando está alguém na oficina. As impressões podem continuar fora de horas.</p>
    <label class="check"><input type="checkbox" id="s-shopon" ${s.shopOn ? 'checked' : ''}> Só começar impressões dentro do horário</label>
    <div class="row">
      <div class="field"><label>Dias abertos</label><div class="days">${[[1,'Seg'],[2,'Ter'],[3,'Qua'],[4,'Qui'],[5,'Sex'],[6,'Sáb'],[0,'Dom']].map(([d, l]) => `<label><input type="checkbox" id="s-day-${d}" ${(s.shopDays || []).includes(d) ? 'checked' : ''}> ${l}</label>`).join('')}</div></div>
      <div class="field"><label for="s-shopa">Abre às</label><input id="s-shopa" type="time" value="${esc(s.shopStart)}"></div>
      <div class="field"><label for="s-shopb">Fecha às</label><input id="s-shopb" type="time" value="${esc(s.shopEnd)}"></div>
    </div>
    <h2 id="biblioteca">Biblioteca de materiais</h2>
    <p class="muted" style="margin:0">Os materiais que escolhe nas peças. O preço por kg daqui é o usado em <b>todos</b> os orçamentos e no preço de referência das peças, seja qual for a bobine usada. O custo real das bobines conta no lucro real das encomendas.</p>
    <div class="items" id="lib-rows">${s.materials.map(libRow).join('')}</div>
    <div class="srow-add"><button type="button" class="btn sm" data-act="lib-add">Adicionar material</button></div>
    <h2>Dados da empresa no PDF do orçamento</h2>
    <div class="row">
      <div class="field"><label for="s-nif">NIF</label><input id="s-nif" value="${esc(s.cNif)}"></div>
      <div class="field"><label for="s-phone">Telefone</label><input id="s-phone" type="tel" value="${esc(s.cPhone)}"></div>
      <div class="field"><label for="s-email">Email</label><input id="s-email" type="email" value="${esc(s.cEmail)}"></div>
      <div class="field"><label for="s-web">Website</label><input id="s-web" value="${esc(s.cWeb)}"></div>
    </div>
    <div class="row">
      <div class="field"><label for="s-address">Morada</label><textarea id="s-address">${esc(s.cAddress)}</textarea></div>
      <div class="field"><label for="s-iban">IBAN (opcional)</label><input id="s-iban" value="${esc(s.cIban)}"><span class="hint">Aparece nas condições de pagamento.</span></div>
    </div>
    <div class="field"><label for="s-docstyle">Aspeto dos documentos para clientes</label>${sel('s-docstyle', [['serras3d', 'Marca Serras3D (logótipo e âmbar)'], ['custom', 'Personalizado (logótipo e cor abaixo)']], s.docStyle || 'serras3d')}
      <span class="hint">Orçamentos, encomendas, comprovativos, página do orçamento online e etiquetas. Com a marca Serras3D, o logótipo e a cor abaixo não são usados.</span><div class="brand-prev">${serraSvg(BRAND.amber, 28)}<span><b>Serras<i>3D</i></b><small>${esc(BRAND.tag)}</small></span></div></div>
    <div class="row">
      <div class="field"><label>Logótipo</label><div class="logo-box"><div class="logo-prev" id="s-logo-prev">${(st.logo !== undefined ? st.logo : s.logo) ? `<img src="${esc(st.logo !== undefined ? st.logo : s.logo)}" alt="Logótipo">` : '<span class="muted">Sem logótipo</span>'}</div>
        <label class="btn sm file-btn">Escolher imagem<input type="file" id="s-logo" accept="image/png,image/jpeg,image/webp,image/svg+xml"></label>${(st.logo !== undefined ? st.logo : s.logo) ? '<button type="button" class="btn ghost sm" data-act="logo-rm">Remover</button>' : ''}</div><span class="hint">PNG com fundo transparente fica melhor.</span></div>
      <div class="field"><label for="s-color">Cor do documento</label><input id="s-color" type="color" value="${esc(s.pdfColor)}" style="height:40px;padding:4px"></div>
    </div>
    <div class="field"><label for="s-cond">Condições (aparecem no fim do orçamento)</label><span class="hint">A divisão do pagamento (adjudicação / entrega) escolhe-se em cada orçamento e aparece no PDF; não precisa de a escrever aqui.</span><textarea id="s-cond" style="min-height:90px">${esc(s.cond)}</textarea></div>
    <div class="actions"><button class="btn primary" type="submit">Guardar definições</button></div>
  </form>
  ${backupPanel()}
  <section class="panel"><div class="panel-h"><h2>Equipa</h2></div><p class="muted" style="margin:0">Todas as pessoas da equipa veem e alteram os mesmos dados, em qualquer aparelho.</p><div id="team"><p class="muted">A carregar…</p></div></section>
  <section class="panel"><div class="panel-h"><h2>Conta</h2></div><p style="margin:0">Sessão iniciada como <b>${esc(ME ? ME.email : '')}</b>.</p><div class="actions"><button type="button" class="btn" data-act="logout">Terminar sessão</button></div></section>`;
}

function artListRow(p){
  const e = expandArt(p), t = artTotals(e), n = e.comps.reduce((a, c) => a + c.qty, 0), sm = stepsMin(e) + e.comps.reduce((a, c) => a + (stepsMin(c) + (+c.laborH || 0) * 60) * c.qty, 0);
  return `<tr class="click" data-act="edit-part" data-id="${p.id}" tabindex="0"><td style="width:52px">${thumbImg(p.thumb)}</td><td><b>${esc(p.name)}</b> <span class="pill info">Artigo</span>${(x => x && x.low ? ` <span class="pill warn" title="Abaixo da margem mínima de ${num(x.min)}%">margem ${num(x.m, 0)}%</span>` : '')(artMargin(p))}${p.sku ? ` <span class="muted mono" style="font-size:.75rem">${esc(p.sku)}</span>` : ''}${(p.files || []).length ? ` <span class="pill" title="${esc(p.files.map(f => f.name).join(', '))}">${p.files.length} ficheiro${p.files.length > 1 ? 's' : ''}</span>` : ''}${p.ref ? `<br><small class="muted mono">${esc(p.ref)}</small>` : ''}<br><small class="muted">${esc(compsText(e))}${(p.mats || []).length ? ' · ' + esc(stockText(p.mats)) : ''}</small></td><td>${esc(clientName(p) || 'Geral')}</td><td>${n} peça${n === 1 ? '' : 's'}</td><td class="r num">${num(t.g, 1)} g</td><td class="r num">${hm(t.h)}</td><td class="r num">${sm ? sm + ' min' : '—'}</td><td class="r num"><b>${eur(partPrice(p))}</b>${hasFixed(p) ? '<br><small class="muted">fixo</small>' : ''}</td>
    <td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-act="quote-part" data-id="${p.id}">Orçamentar</button><button class="btn ghost sm danger" data-act="del" data-col="parts" data-id="${p.id}">Eliminar</button></td></tr>`;
}
function vParts(){
  const q = st.partQ.trim().toLowerCase();
  const list = S.parts.filter(p => (!st.partClient || (st.partClient === '__geral' ? !p.clientId : p.clientId === st.partClient)) && (!q || `${p.name} ${p.ref} ${clientName(p)}`.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  return `<div class="head"><div><div class="eyebrow">Catálogo</div><h1>Peças</h1><p>${(n => `${n} peça${n === 1 ? '' : 's'}`)(S.parts.filter(x => !isArt(x)).length)}${S.parts.some(isArt) ? ` e ${S.parts.filter(isArt).length} artigo${S.parts.filter(isArt).length === 1 ? '' : 's'} composto${S.parts.filter(isArt).length === 1 ? '' : 's'}` : ''} no catálogo. Os orçamentos são montados a partir daqui.</p></div>
    <div class="actions"><button class="btn" data-act="import-parts">Importar G-code</button><button class="btn" data-act="new-art">Novo artigo composto</button><button class="btn primary" data-act="new-part">Nova peça</button></div></div>
    <div class="filters"><div class="field" style="flex:1;min-width:200px"><label for="f-part-q">Procurar</label><input id="f-part-q" type="search" value="${esc(st.partQ)}" placeholder="Nome, referência ou cliente"></div>
      <div class="field"><label for="f-part-client">Cliente</label>${sel('f-part-client', [['', 'Todos'], ['__geral', 'Gerais (sem cliente)']].concat(clientOpts()), st.partClient)}</div></div>
    ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th></th><th>Peça</th><th>Cliente</th><th>Material</th><th class="r">Filamento</th><th class="r">Impressão</th><th class="r">Mão de obra</th><th class="r">Preço</th><th></th></tr></thead><tbody>
      ${list.map(p => isArt(p) ? artListRow(p) : `<tr class="click" data-act="edit-part" data-id="${p.id}" tabindex="0"><td style="width:52px">${thumbImg(p.thumb)}</td><td><b>${esc(p.name)}</b>${(p.files || []).length ? ` <span class="pill" title="${esc(p.files.map(f => f.name).join(', '))}">${p.files.length} ficheiro${p.files.length > 1 ? 's' : ''}</span>` : ''}${p.ref ? `<br><small class="muted mono">${esc(p.ref)}</small>` : ''}</td><td>${esc(clientName(p) || 'Geral')}</td><td>${filsOf(p).length > 1 ? `<span class="sws">${filsOf(p).map(f => swatch(matHex(f.mat) || f.hex)).join('')}</span>` : ''}${esc(filsTypes(p) || '—')}${filsOf(p).length > 1 ? ` <small class="muted">(${filsOf(p).length} filamentos)</small>` : ''}</td><td class="r num">${num(sumG(filsOf(p)), 1)} g</td><td class="r num">${hm(p.hours)}</td><td class="r num">${p.laborH ? num(p.laborH * 60) + ' min' : '—'}</td><td class="r num">${hasFixed(p) ? `<b>${eur(p.price)}</b>` : `${eur(partPrice(p))}<br><small class="warn-txt">calculado · sem preço</small>`}</td>
        <td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-act="art-from-part" data-id="${p.id}">Criar artigo</button><button class="btn ghost sm danger" data-act="del" data-col="parts" data-id="${p.id}">Eliminar</button></td></tr>`).join('')}
    </tbody></table></div><p class="muted" style="margin:0;font-size:.82rem">Preço de venda por unidade, com IVA incluído. No orçamento entra este preço e só o desconto o altera. Peças sem preço definido usam o cálculo pelo custo (margens das Definições).</p>`
    : `<div class="empty">${S.parts.length ? 'Nenhuma peça corresponde à pesquisa.' : 'Ainda não tem peças no catálogo. Crie uma à mão ou importe ficheiros G-code.'}<div class="actions"><button class="btn" data-act="import-parts">Importar G-code</button><button class="btn" data-act="new-part">Nova peça</button></div></div>`}`;
}
function vClients(){
  const tab = st.cliTab || 'clientes';
  const tabs = `<div class="chips tabs">${[['clientes', 'Clientes'], ['pessoa', `Interessados (${S.leads.filter(l => (l.kind || 'pessoa') === 'pessoa').length})`], ['empresa', `Empresas a contactar (${S.leads.filter(l => l.kind === 'empresa').length})`]].map(([k, l]) => `<button class="chip" data-act="filter" data-k="cliTab" data-v="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>`;
  if (tab !== 'clientes') return `<div class="head"><div><div class="eyebrow">Base de dados</div><h1>${tab === 'empresa' ? 'Empresas a contactar' : 'Interessados'}</h1><p>${tab === 'empresa' ? 'Brindes personalizados para empresas: contactos e seguimento.' : 'Contactos recolhidos nas feiras, com consentimento para receber novidades.'}</p></div></div>${tabs}${vLeads(tab)}`;
  return vClientsList(tabs);
}
function vClientsList(tabs){
  const q = st.clientQ.trim().toLowerCase();
  const list = S.clients.filter(c => !q || `${c.name} ${c.nif} ${c.email} ${c.phone}`.toLowerCase().includes(q)).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt'));
  const info = c => clientStats(c);
  return `<div class="head"><div><div class="eyebrow">Base de dados</div><h1>Clientes</h1><p>${S.clients.length} clientes</p></div>
    <div class="actions"><button class="btn primary" data-act="new-client">Novo cliente</button></div></div>
    ${tabs}<div class="filters"><div class="field" style="flex:1;min-width:200px"><label for="f-client-q">Procurar</label><input id="f-client-q" type="search" value="${esc(st.clientQ)}" placeholder="Nome, NIF, email ou telefone"></div></div>
    ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Cliente</th><th>NIF</th><th>Contacto</th><th class="r">Encomendas</th><th class="r">Faturado</th><th class="r">Em dívida</th><th class="r">Lucro</th><th></th></tr></thead><tbody>
      ${list.map(c => { const i = info(c); return `<tr class="click" data-act="edit-client" data-id="${c.id}" tabindex="0"><td><b>${esc(c.name)}</b>${c.reseller ? ' <span class="pill info">revendedor</span>' : ''}${c.source ? `<br><small class="muted">${esc(c.source)}</small>` : ''}</td><td class="mono">${esc(c.nif || '—')}</td><td>${esc(c.email || '')}${c.email && c.phone ? '<br>' : ''}${esc(c.phone || '')}${!c.email && !c.phone ? '—' : ''}</td><td class="r num">${i.os.length}</td><td class="r num">${eur(i.billed)}</td><td class="r num ${i.debt > .004 ? 'neg-txt' : ''}">${i.debt > .004 ? eur(i.debt) : '—'}</td><td class="r num ${i.profit < 0 ? 'neg-txt' : ''}">${eur(i.profit)}</td>
        <td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-act="quote-client" data-id="${c.id}">Novo orçamento</button><button class="btn ghost sm danger" data-act="del" data-col="clients" data-id="${c.id}">Eliminar</button></td></tr>`; }).join('')}
    </tbody></table></div>`
    : `<div class="empty">${S.clients.length ? 'Nenhum cliente corresponde à pesquisa.' : 'Ainda não registou clientes.'}<button class="btn" data-act="new-client">Adicionar cliente</button></div>`}`;
}

// lucro de uma encomenda: real (impressões registadas) quando já há impressões; antes disso, o previsto no orçamento
function orderProfit(o){ const r = orderResult(o); const real = r.nJobs > 0; return {revenue:r.revenue, cost:real ? r.cost : r.revenue - (r.planned ?? r.profit), profit:real ? r.profit : (r.planned ?? r.profit), real}; }
function clientStats(c){
  const qs = S.quotes.filter(x => x.clientId === c.id), os = S.orders.filter(o => o.clientId === c.id && !o.repair && o.closed !== 'cancelada');
  const acc = qs.filter(x => x.status === 'aceite'), sent = qs.filter(x => x.status !== 'rascunho');
  const money = os.map(orderMoney), pr = os.map(orderProfit);
  const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
  const dates = os.map(o => o.date).concat(qs.map(q => q.date)).filter(Boolean).sort();
  return {qs, os, nQ:qs.length, nAcc:acc.length, rate:sent.length ? acc.length / sent.length * 100 : null, billed:sum(money, m => m.total), paid:sum(money, m => m.paid), debt:sum(money, m => m.due),
    revenue:sum(pr, p => p.revenue), profit:sum(pr, p => p.profit), first:dates[0] || '', last:dates[dates.length - 1] || '', parts:S.parts.filter(p => p.clientId === c.id)};
}
function clientCard(c){
  const k = clientStats(c), L = (l, v, cls = '') => `<div class="kpi ${cls}"><span>${l}</span><b>${v}</b></div>`;
  const qrow = q => { const [l, cls] = QSTATUS[q.status] || ['—', '']; return `<tr class="click" data-act="edit-quote" data-id="${q.id}"><td class="mono">${esc(q.number)}</td><td>${fmtDate(q.date)}</td><td><span class="pill ${cls}">${l}</span></td><td class="r num">${eur(calcQuote(q).total)}</td></tr>`; };
  const orow = o => { const st = orderState(o), [l, cls] = OSTATUS[st.status] || ['—', ''], m = orderMoney(o), pf = orderProfit(o); return `<tr class="click" data-act="edit-order" data-id="${o.id}"><td class="mono">${esc(o.number)}</td><td>${fmtDate(o.date)}</td><td><span class="pill ${cls}">${l}</span></td><td class="r num">${eur(m.total)}</td><td class="r num ${m.due > .004 ? 'neg-txt' : ''}">${m.due > .004 ? eur(m.due) : '—'}</td><td class="r num ${pf.profit < 0 ? 'neg-txt' : ''}">${eur(pf.profit)}${pf.real ? '' : '<small class="muted"> prev.</small>'}</td></tr>`; };
  const byDate = (a, b) => (b.date || '').localeCompare(a.date || '');
  const contact = [c.nif ? 'NIF ' + c.nif : '', c.phone, c.email, c.source ? 'origem: ' + c.source : '', c.reseller ? `revendedor (−${num(+c.resaleDisc || 0)}%)` : ''].filter(Boolean);
  openDlg(c.name, `<div class="ccard">
    <p class="muted" style="margin:0">${esc(contact.join(' · ') || 'Sem contactos')}${c.address ? `<br>${esc(c.address).replace(/\n/g, ', ')}` : ''}${k.first ? `<br>Cliente desde ${fmtDate(k.first)} · último movimento a ${fmtDate(k.last)}` : ''}</p>
    ${c.notes ? `<p class="hint" style="margin:0">${esc(c.notes)}</p>` : ''}
    <div class="ckpis">${L('Faturado', eur(k.billed))}${L('Pago', eur(k.paid))}${L('Em dívida', eur(k.debt), k.debt > .004 ? 'bad' : '')}${L('Lucro', eur(k.profit), k.profit < 0 ? 'bad' : '')}${L('Margem', k.revenue ? num(k.profit / k.revenue * 100, 1) + '%' : '—')}${L('Orçamentos aceites', `${k.nAcc}/${k.nQ}${k.rate != null ? ` · ${num(k.rate)}%` : ''}`)}</div>
    <h3>Encomendas</h3>${k.os.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Data</th><th>Estado</th><th class="r">Total</th><th class="r">Em dívida</th><th class="r">Lucro</th></tr></thead><tbody>${k.os.sort(byDate).map(orow).join('')}</tbody></table></div>` : '<p class="muted" style="margin:0">Sem encomendas.</p>'}
    <h3>Orçamentos</h3>${k.qs.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Data</th><th>Estado</th><th class="r">Total</th></tr></thead><tbody>${k.qs.sort(byDate).map(qrow).join('')}</tbody></table></div>` : '<p class="muted" style="margin:0">Sem orçamentos.</p>'}
    ${consignHtml(c)}
    ${k.parts.length ? `<h3>Artigos e peças deste cliente</h3><p style="margin:0">${k.parts.map(p => `<button type="button" class="chip" data-act="edit-part" data-id="${p.id}">${esc(p.name)}</button>`).join(' ')}</p>` : ''}
    <p class="muted" style="margin:0;font-size:.8rem">O lucro usa o custo real das impressões registadas; nas encomendas ainda sem impressões usa o previsto no orçamento (prev.).</p></div>`,
  {wide:true, submit:'', extra:`<div class="actions"><button type="button" class="btn" data-act="edit-client-form" data-id="${c.id}">Editar dados</button><button type="button" class="btn primary" data-act="quote-client" data-id="${c.id}">Novo orçamento</button></div>`});
}

/* ---------- encomendas e produção ---------- */
const OSTATUS = {pendente:['Por planear','warn'], planeada:['Planeada','info'], em_producao:['Em produção','info'], acabamento:['Em acabamento','warn'], pronta:['Pronta','ok'], entregue:['Entregue',''], cancelada:['Cancelada','bad']};
const PSTATUS = {planeada:['Planeada','info'], a_imprimir:['A imprimir','warn'], concluida:['Concluída','ok'], falhada:['Falhada','bad']};
const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const localDT = x => `${ymd(x)}T${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
const roundUp15 = d => { const x = new Date(d); x.setSeconds(0, 0); const m = x.getMinutes(); if (m % 15) x.setMinutes(m + 15 - m % 15); return x; };
const fmtDT = s => s ? new Date(s).toLocaleString('pt-PT', {weekday:'short', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'}) : '—';
const fmtT = d => d.toLocaleTimeString('pt-PT', {hour:'2-digit', minute:'2-digit'});
function addBusinessDays(d, n){ const x = new Date(d + 'T12:00'); let k = 0; while (k < n){ x.setDate(x.getDate() + 1); const w = x.getDay(); if (w !== 0 && w !== 6) k++; } return ymd(x); }
function businessDaysBetween(a, b){ if (!a || !b || b <= a) return 0; const x = new Date(a + 'T12:00'), e = new Date(b + 'T12:00'); let n = 0; while (x < e){ x.setDate(x.getDate() + 1); const w = x.getDay(); if (w !== 0 && w !== 6) n++; } return n; }
const planEnd = p => new Date(new Date(p.start).getTime() + (+p.hours || 0) * 3600e3);
const activePlan = p => p.status === 'planeada' || p.status === 'a_imprimir';
function nextFree(printerId, from){
  let t = from ? new Date(from) : new Date(); const now = new Date(); if (t < now) t = now;
  S.plan.filter(p => p.printerId === printerId && activePlan(p)).forEach(p => { const e = planEnd(p); if (e > t) t = e; });
  return nextStart(roundUp15(t));
}
// horário da oficina: as impressões só começam com alguém presente (podem acabar fora de horas)
const hmMin = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
function shopHours(){ const s = settings(); return {on:!!s.shopOn && (s.shopDays || []).length > 0, days:s.shopDays || [], a:hmMin(s.shopStart || '09:00'), b:hmMin(s.shopEnd || '19:00')}; }
function nextStart(d){
  const h = shopHours(), x = new Date(d);
  if (!h.on || h.b <= h.a) return x;
  for (let i = 0; i < 15; i++){
    if (h.days.includes(x.getDay())){
      const open = new Date(x); open.setHours(0, h.a, 0, 0); const close = new Date(x); close.setHours(0, h.b, 0, 0);
      if (x < open) return open;
      if (x < close) return x;
    }
    x.setDate(x.getDate() + 1); x.setHours(0, 0, 0, 0);
  }
  return new Date(d);
}
// filamento reservado pelas impressões da fila (ainda não descontado nas bobines)
function reservations(extra){
  const sp = {}, mat = {};
  S.plan.filter(activePlan).concat(extra || []).forEach(p => filsOf(p).forEach(f => {
    const g = +f.grams || 0; if (!g) return;
    if (f.spoolId && S.spools.some(s => s.id === f.spoolId)) sp[f.spoolId] = (sp[f.spoolId] || 0) + g;
    else { const t = matType(f.mat) || 'Sem material'; const k = t + '|' + (matHex(f.mat) || f.hex || ''); (mat[k] = mat[k] || {type:t, hex:matHex(f.mat) || f.hex || '', label:matLabel(f.mat) || t, g:0}).g += g; }
  }));
  return {sp, mat};
}
function filShortage(extra){
  const {sp, mat} = reservations(extra), rows = [], free = s => Math.max(0, spoolRemain(s) - (sp[s.id] || 0));
  Object.entries(sp).forEach(([id, g]) => {
    const s = S.spools.find(x => x.id === id), have = spoolRemain(s);
    if (g > have + .5){ const alt = S.spools.filter(x => x.id !== id && x.material === s.material && (x.hex || '').toLowerCase() === (s.hex || '').toLowerCase()).reduce((a, x) => a + free(x), 0);
      rows.push({label:spoolLabel(s), hex:s.hex, need:g, have, short:g - have, alt, buy:Math.max(0, g - have - alt), spoolId:id}); }
  });
  Object.values(mat).forEach(m => {
    const have = S.spools.filter(x => x.material === m.type).reduce((a, x) => a + free(x), 0);
    if (m.g > have + .5) rows.push({label:m.label + ' (sem bobine escolhida)', hex:m.hex, need:m.g, have, short:m.g - have, alt:0, buy:m.g - have});
  });
  return rows;
}
const shortTxt = r => `${esc(r.label)}: precisa de ${num(r.need)} g, há ${num(r.have)} g${r.alt > .5 ? ` (+${num(r.alt)} g noutras bobines iguais)` : ''}`;
function shortHtml(rows){
  return rows.map(r => `<div class="l ${r.buy > .5 ? 'neg' : 'warn-txt'}"><span>${swatch(r.hex)} ${shortTxt(r)}</span><span>${r.buy > .5 ? 'faltam ' + num(r.buy) + ' g' : 'trocar de bobine'}</span></div>`).join('');
}
function nextNumber(list, prefix){
  const y = today().slice(0, 4), n = list.filter(x => (x.number || '').startsWith(`${prefix}-${y}-`)).map(x => +x.number.split('-')[2] || 0);
  return `${prefix}-${y}-${String((n.length ? Math.max(...n) : 0) + 1).padStart(3, '0')}`;
}
// unidades a imprimir: as peças, e cada peça dos artigos compostos (× artigos)
// (as unidades já tiradas do stock de artigos prontos, o.fromStock[linha], não se imprimem)
const lineNeed = (o, it) => Math.max(0, (+it.qty || 0) - (+((o.fromStock || {})[it.id]) || 0));
const prodUnits = o => (o.items || []).flatMap(it => isArt(it) ? (it.comps || []).map(c => ({...c, id:it.id + '_' + c.id, parentId:it.id, desc:`${c.desc} · ${it.desc}`, qty:(+c.qty || 0) * lineNeed(o, it), variant:it.variant || null})) : [{...it, qty:lineNeed(o, it)}]);
// passos acompanhados na encomenda: os das peças de cada artigo + os do artigo (sem passos = "Montagem")
function trackSteps(it){
  if (!isArt(it)) return cp(it.steps || []);
  const st = (it.comps || []).flatMap(c => (c.steps || []).map(t => ({id:c.id + '_' + t.id, name:`${t.name} · ${c.desc}`, min:(+t.min || 0) * (+c.qty || 1)}))).concat(cp(it.steps || []));
  return st.length ? st : [{id:'montagem', name:'Montagem', min:0}];
}
function orderState(o){
  const items = prodUnits(o).map(it => {
    const done = S.jobs.filter(j => j.orderId === o.id && j.itemId === it.id && j.result === 'sucesso').reduce((a, j) => a + (+j.qty || 1), 0);
    const pl = S.plan.filter(p => p.orderId === o.id && p.itemId === it.id && activePlan(p));
    const planned = pl.reduce((a, p) => a + (+p.qty || 0), 0);
    return {...it, done, planned, printing:pl.some(p => p.status === 'a_imprimir'), toPlan:Math.max(0, (+it.qty || 0) - done - planned)};
  });
  const sum = k => items.reduce((a, i) => a + i[k], 0);
  const total = items.reduce((a, i) => a + (+i.qty || 0), 0), done = items.reduce((a, i) => a + Math.min(i.done, +i.qty || 0), 0);
  const planned = sum('planned'), toPlan = sum('toPlan');
  const fin = (o.items || []).filter(it => (it.steps || []).length && lineNeed(o, it) > 0).map(it => {
    const us = items.filter(u => u.id === it.id || u.parentId === it.id), sd = it.stepsDone || {};
    const nDone = it.steps.filter(t => sd[t.id]).length;
    return {it, printed:us.every(u => u.done >= (+u.qty || 0)), nDone, n:it.steps.length, complete:nDone === it.steps.length};
  });
  const finOk = fin.every(f => f.complete), printedAll = done >= total;
  const allStock = (o.items || []).length > 0 && (o.items || []).every(it => lineNeed(o, it) === 0);
  const status = o.closed || (allStock ? 'pronta' : null) || ((total || fin.length) && printedAll ? (finOk ? 'pronta' : 'acabamento') : (done > 0 || items.some(i => i.printing) || fin.some(f => f.nDone)) ? 'em_producao' : planned > 0 ? 'planeada' : 'pendente');
  const open = !['pronta', 'entregue', 'cancelada'].includes(status);
  return {items, fin, total, done, planned, toPlan, status, open, late: open && o.due && o.due < today(), pct: total ? done / total : 0};
}
const orderOf = q => S.orders.find(o => o.quoteId === q.id);
// prazo realista: põe na fila as impressões já planeadas, as das encomendas ainda por planear e as deste orçamento,
// distribuídas pelas impressoras ativas e pelo horário da oficina; depois soma o acabamento e 1 dia útil para embalar/enviar
function deliveryEstimate(q){
  const prs = activePrinters(); if (!prs.length || !(q.items || []).length) return null;
  const free = {}; prs.forEach(p => free[p.id] = nextFree(p.id));
  const per = h => Math.max(1, Math.floor(8 / Math.max(+h || 0, .1)));
  const sched = (h, n) => { let left = n, end = null; while (left > 0){ const k = Math.min(per(h), left), pid = Object.keys(free).sort((a, b) => free[a] - free[b])[0], e = new Date(free[pid].getTime() + h * k * 3600e3);
    free[pid] = nextStart(roundUp15(e)); end = !end || e > end ? e : end; left -= k; } return end; };
  let queueH = 0;
  S.orders.filter(o => o.quoteId !== q.id).forEach(o => { const st = orderState(o); if (!st.open) return; st.items.filter(i => i.toPlan > 0 && +i.hours > 0).forEach(i => { queueH += i.hours * i.toPlan; sched(+i.hours, i.toPlan); }); });
  queueH += S.plan.filter(activePlan).reduce((a, p) => a + Math.max(0, (planEnd(p) - Math.max(Date.now(), new Date(p.start).getTime())) / 3600e3), 0);
  const units = prodUnits({items:q.items}).filter(u => +u.hours > 0 && +u.qty > 0);
  let ready = new Date(), ownH = 0;
  units.forEach(u => { ownH += u.hours * u.qty; const e = sched(+u.hours, +u.qty); if (e && e > ready) ready = e; });
  const finMin = (q.items || []).reduce((a, it) => a + (+it.qty || 0) * (isArt(it) ? stepsMin(it) + (it.comps || []).reduce((b, c) => b + (stepsMin(c) + (+c.laborH || 0) * 60) * (+c.qty || 0), 0) : stepsMin(it) + (+it.laborH || 0) * 60), 0) + (+q.laborH || 0) * 60;
  const h = shopHours(), dayMin = h.on && h.b > h.a ? (h.b - h.a) * .5 : 240;
  const finDays = Math.ceil(finMin / dayMin), date = addBusinessDays(ymd(ready), finDays + 1);
  return {days:Math.max(1, businessDaysBetween(today(), date)), date, ready:ymd(ready), queueH, ownH, finMin, finDays};
}

function orderFromQuote(q, id = uid()){
  const c = calcQuote(q);
  const o = {id, number:nextNumber(S.orders, 'ENC'), quoteId:q.id, quoteNumber:q.number, clientId:q.clientId || '', client:clientName(q), date:today(),
    due: addBusinessDays(today(), +q.deliveryDays || 0), closed:'', notes:q.notes || '', total:c.total, net:c.net, plannedCost:r2(c.cost), plannedProfit:r2(c.profit), payAdj:paySplit(q, c.total).pAdj, printerId:q.printerId || '',
    items:(q.items || []).map(it => isArt(it)
      ? {id:it.id, partId:it.partId || '', kind:'artigo', desc:vdesc(it), ...(it.variant ? {variant:cp(it.variant)} : {}), ref:it.ref || '', qty:+it.qty || 1, thumb:it.thumb || '', mats:cp(it.mats || []), steps:trackSteps(it), stepsDone:{},
         comps:(it.comps || []).map(c => withFils({id:c.id, partId:c.partId || '', desc:c.desc, ref:c.ref || '', qty:+c.qty || 1, hours:+c.hours || 0, mats:cp(c.mats || []), thumb:(S.parts.find(x => x.id === c.partId) || {}).thumb || ''}, filsOf(c)))}
      : withFils({id:it.id, partId:it.partId || '', desc:it.desc, ref:it.ref || '', hours:+it.hours || 0, qty:+it.qty || 1, mats:cp(it.mats || []), steps:trackSteps(it), stepsDone:{}, thumb:it.thumb || ''}, filsOf(it))), packs:cp(settings().packs || [])};
  // valor e custo de cada linha (sem IVA), para os relatórios das encomendas que não vêm de um orçamento
  o.items.forEach((it, i) => { const l = c.lines[i]; if (l){ it.lineNet = r2(c.incl ? l.netEx : l.net); it.lineCost = r2(l.cost); } });
  if (JSON.stringify(o).length > 200000) o.items.forEach(it => { it.thumb = ''; (it.comps || []).forEach(c => { c.thumb = ''; }); });
  return o;
}
// rascunho da encomenda guardado no orçamento partilhado: o servidor cria a encomenda no momento em que o cliente aceita
function orderDraftOf(q){ const o = orderFromQuote(q, 'o_' + q.id); delete o.number; delete o.date; delete o.due; return o; }
async function convertQuote(q){
  const ex = orderOf(q); if (ex){ orderForm(ex); return; }
  if (!(q.items || []).length){ toast('O orçamento não tem peças.'); return; }
  const o = orderFromQuote(q);
  if (q.status !== 'aceite') await put('quotes', {...q, status:'aceite'});
  await put('orders', o);
  toast(`Encomenda ${o.number} criada.`);
  S.orders.some(x => x.id === o.id) || S.orders.push(o);
  orderForm(o);
}
// orçamento aceite pelo cliente na página online → cria logo a encomenda (id fixo, para não duplicar entre aparelhos)
let autoBusy = false;
async function autoOrders(){
  if (autoBusy || !WS) return; autoBusy = true; let made = 0;
  try{
    for (const q of S.quotes.filter(q => q.acceptedOnline && !q.autoOrder && !orderOf(q) && (q.items || []).length)){
      const id = 'o_' + q.id; if (S.orders.some(o => o.id === id)) continue;
      const o = orderFromQuote(q, id);
      const note = q.acceptedOnline.note ? `Nota do cliente ao aceitar: ${q.acceptedOnline.note}` : '';
      o.notes = [o.notes, note].filter(Boolean).join('\n'); o.auto = true;
      await put('orders', o); S.orders.some(x => x.id === o.id) || S.orders.push(o);
      await put('quotes', {...q, status:'aceite', autoOrder:o.id});
      toast(`${q.acceptedOnline.name || 'O cliente'} aceitou o orçamento ${q.number}: criada a encomenda ${o.number}.`); made++;
    }
  }catch(e){ console.error(e); }
  finally{ autoBusy = false; if (made) render(); }
}

/* ---------- pagamentos, faturas e lucro real ---------- */
const PMETHODS = ['Transferência', 'MB Way', 'Multibanco', 'Numerário', 'Cartão', 'Outro'];
function orderMoney(o){
  const total = r2(+o.total || 0), ps = paySplit(o, total);
  const paid = r2((o.payments || []).reduce((a, p) => a + (+p.amount || 0), 0));
  const due = r2(Math.max(0, total - paid)), adjDue = r2(Math.max(0, ps.adj - paid));
  const state = total > 0 && paid >= total - 0.004 ? 'pago' : paid > 0.004 ? 'parcial' : 'por pagar';
  return {total, ps, paid, due, adjDue, state};
}
const PAYSTATE = {pago:['Pago', 'ok'], parcial:['Pago em parte', 'warn'], 'por pagar':['Por pagar', '']};
// custo real de uma encomenda: impressões registadas (incluindo falhadas) + mão de obra e extras do orçamento + materiais do stock gastos
function orderResult(o){
  const s = settings(), q = S.quotes.find(x => x.id === o.quoteId);
  const rate = q && q.laborRate != null && q.laborRate !== '' ? +q.laborRate : s.labor;
  const jobs = S.jobs.filter(j => j.orderId === o.id);
  let mat = 0, energy = 0, wear = 0, failed = 0, nFail = 0;
  jobs.forEach(j => {
    const m = usesOf(j).reduce((a, u) => a + u.grams / 1000 * spoolEurKg(S.spools.find(x => x.id === u.spoolId)), 0);
    const pr = S.printers.find(x => x.id === j.printerId) || {};
    const e = (+j.hours || 0) * (+pr.watts || 0) / 1000 * s.kwh, w = (+j.hours || 0) * (pr.price && pr.life ? pr.price / pr.life : 0);
    mat += m; energy += e; wear += w;
    if (j.result === 'falha'){ failed += m + e + w; nFail++; }
  });
  const uc = l => (l || []).reduce((b, u) => b + (+u.qty || 0) * (+u.cost || 0), 0);
  const stockCost = jobs.reduce((a, j) => a + uc(j.stockUses), 0) + uc(o.stockUses) + uc(o.asmUses);
  const cq = q ? calcQuote(q) : null;
  const labor = cq ? cq.labor : 0;
  const extras = q ? (+q.extras || 0) + cq.other : 0;
  const cost = mat + energy + wear + labor + extras + stockCost;
  const revenue = o.net != null ? +o.net : (q ? calcQuote(q).net : 0);
  const planned = o.plannedProfit != null ? +o.plannedProfit : (q ? calcQuote(q).profit : null);
  const profit = revenue - cost;
  return {revenue, mat, energy, wear, labor, extras, stockCost, failed, nFail, cost, profit, planned, margin:revenue ? profit / revenue * 100 : 0, nJobs:jobs.length};
}
// relatório: encomendas com impressões no mês escolhido
// lucro por artigo e por cliente, nas encomendas do período (real se já há impressões; senão o previsto)
const PROF_PER = {mes:'Este mês', '3m':'Últimos 3 meses', ano:'Este ano', tudo:'Tudo'};
function profitBreakdown(per){
  const t = today(), from = per === 'mes' ? t.slice(0, 7) + '-01' : per === '3m' ? addDaysStr(t, -91) : per === 'ano' ? t.slice(0, 4) + '-01-01' : '';
  const orders = S.orders.filter(o => !isInternal(o) && o.closed !== 'cancelada' && (!from || (o.date || '') >= from));
  const arts = {}, cls = {};
  orders.forEach(o => {
    const pf = orderProfit(o), q = S.quotes.find(x => x.id === o.quoteId), c = q ? calcQuote(q) : null;
    const ck = o.clientId || '__' + (clientName(o) || 'Sem cliente'), cr = cls[ck] = cls[ck] || {name:clientName(o) || 'Sem cliente', id:o.clientId, n:0, rev:0, cost:0, profit:0, debt:0};
    cr.n++; cr.rev += pf.revenue; cr.cost += pf.cost; cr.profit += pf.profit; cr.debt += orderMoney(o).due;
    const add = (k, name, units, rev, cost) => { const a = arts[k] = arts[k] || {name, units:0, rev:0, cost:0, n:0}; a.units += units; a.rev += rev; a.cost += cost; a.n++; };
    if ((!c || !c.lines.length) && (o.items || []).some(it => it.lineNet != null)){
      const tr = o.items.reduce((a, it) => a + (+it.lineNet || 0), 0) || 1, tc = o.items.reduce((a, it) => a + (+it.lineCost || 0), 0) || 1;
      o.items.forEach(it => add(it.partId || 'l_' + it.desc, (S.parts.find(p => p.id === it.partId) || {}).name || it.desc, +it.qty || 0, pf.revenue * (+it.lineNet || 0) / tr, pf.cost * (+it.lineCost || 0) / tc));
      return; }
    if (!c || !c.lines.length){ add('__sem', 'Encomendas sem orçamento', 0, pf.revenue, pf.cost); return; }
    const lrev = c.lines.map(l => c.incl ? l.netEx : l.net * (c.net && c.gross - c.discount ? c.net / (c.gross - c.discount) : 1)), sumRev = lrev.reduce((a, v) => a + v, 0);
    const sumCost = c.lines.reduce((a, l) => a + l.cost, 0) || 1;
    (q.items || []).forEach((it, i) => add(it.partId || 'l_' + it.desc, it.desc || 'Artigo', +it.qty || 0, lrev[i], pf.cost * c.lines[i].cost / sumCost));
    const rest = pf.revenue - sumRev; if (Math.abs(rest) > .004) add('__extra', 'Portes, urgência e extras', 0, rest, 0);
  });
  const sales = S.sales.filter(x => !from || x.date >= from);
  if (sales.length){ const sb_ = cls.__sales = {name:'Venda rápida (feiras)', id:'', n:0, rev:0, cost:0, profit:0, debt:0};
    sales.forEach(x => { const f = x.gross ? x.total / x.gross : 1; sb_.n++;
      x.lines.forEach(l => { const rev = l.price * l.qty * f / (1 + (+l.vatRate || 0) / 100), cost = (+l.cost || 0) * l.qty; sb_.rev += rev; sb_.cost += cost;
        const k = l.partId || 'l_' + l.desc, a = arts[k] = arts[k] || {name:(S.parts.find(p => p.id === l.partId) || {}).name || l.desc, units:0, rev:0, cost:0, n:0}; a.units += l.qty; a.rev += rev; a.cost += cost; a.n++; }); });
    sb_.profit = sb_.rev - sb_.cost; }
  return {orders, sales, arts:Object.values(arts).map(a => ({...a, profit:a.rev - a.cost})).sort((a, b) => b.profit - a.profit), cls:Object.values(cls).sort((a, b) => b.profit - a.profit)};
}
function profitByPanels(){
  const per = st.profPer || 'ano', k = profitBreakdown(per), pc = (p, r) => r ? pctTxt(r2(p / r * 100)) : '—';
  const chips = Object.entries(PROF_PER).map(([v, l]) => `<button class="chip" data-act="filter" data-k="profPer" data-v="${v}" aria-pressed="${per === v}">${l}</button>`).join('');
  const neg = v => v < 0 ? 'neg-txt' : '';
  return `<div class="panel-h"><div><h2>Lucro por artigo e por cliente</h2><small class="muted">${k.orders.length} encomenda${k.orders.length === 1 ? '' : 's'}${k.sales.length ? ` e ${k.sales.length} venda${k.sales.length === 1 ? '' : 's'} rápida${k.sales.length === 1 ? '' : 's'}` : ''} (pela data). Valores sem IVA; lucro real quando já há impressões registadas, senão o previsto.</small></div><div class="chips">${chips}</div></div>
    ${k.orders.length || k.sales.length ? `<div class="prof-grid">
      <section class="panel"><h3>Por artigo</h3><div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Un.</th><th class="r">Faturado</th><th class="r">Lucro</th><th class="r">Margem</th><th class="r">Lucro/un.</th></tr></thead><tbody>
        ${k.arts.map(a => `<tr><td>${esc(a.name)}</td><td class="r num">${a.units || '—'}</td><td class="r num">${eur(a.rev)}</td><td class="r num ${neg(a.profit)}"><b>${eur(a.profit)}</b></td><td class="r num">${pc(a.profit, a.rev)}</td><td class="r num">${a.units ? eur(a.profit / a.units) : '—'}</td></tr>`).join('')}
      </tbody></table></div></section>
      <section class="panel"><h3>Por cliente</h3><div class="tbl-wrap"><table><thead><tr><th>Cliente</th><th class="r">Enc.</th><th class="r">Faturado</th><th class="r">Lucro</th><th class="r">Margem</th><th class="r">Em dívida</th></tr></thead><tbody>
        ${k.cls.map(c => `<tr ${c.id ? `class="click" data-act="edit-client" data-id="${c.id}" tabindex="0"` : ''}><td>${esc(c.name)}</td><td class="r num">${c.n}</td><td class="r num">${eur(c.rev)}</td><td class="r num ${neg(c.profit)}"><b>${eur(c.profit)}</b></td><td class="r num">${pc(c.profit, c.rev)}</td><td class="r num ${c.debt > .004 ? 'neg-txt' : ''}">${c.debt > .004 ? eur(c.debt) : '—'}</td></tr>`).join('')}
      </tbody></table></div></section></div>` : '<div class="empty">Sem encomendas neste período.</div>'}`;
}
function profitTable(month){
  const ids = new Set(S.jobs.filter(j => j.orderId && monthOf(j.date) === month).map(j => j.orderId));
  const list = S.orders.filter(o => ids.has(o.id) && !isInternal(o)).map(o => ({o, r:orderResult(o), m:orderMoney(o)})).sort((a, b) => a.r.margin - b.r.margin);
  if (!list.length) return '';
  const t = list.reduce((a, x) => ({rev:a.rev + x.r.revenue, cost:a.cost + x.r.cost, profit:a.profit + x.r.profit, planned:a.planned + (x.r.planned || 0)}), {rev:0, cost:0, profit:0, planned:0});
  return `<section class="panel"><div class="panel-h"><h2>Lucro por encomenda</h2><span class="muted">encomendas com impressões em ${new Date(month + '-15').toLocaleDateString('pt-PT', {month:'long', year:'numeric'})}</span></div>
    <div class="tbl-wrap"><table><thead><tr><th>Encomenda</th><th>Cliente</th><th class="r">Valor s/ IVA</th><th class="r">Custo real</th><th class="r">Lucro real</th><th class="r">Previsto</th><th class="r">Margem</th><th>Pagamento</th></tr></thead><tbody>
      ${list.map(({o, r, m}) => `<tr class="click" data-act="edit-order" data-id="${o.id}" tabindex="0"><td class="num">${esc(o.number)}</td><td>${esc(clientName(o) || '—')}</td><td class="r num">${eur(r.revenue)}</td><td class="r num">${eur(r.cost)}${r.nFail ? `<br><small class="muted">${r.nFail} falhada${r.nFail > 1 ? 's' : ''}: ${eur(r.failed)}</small>` : ''}</td><td class="r num"><b class="${r.profit < 0 ? 'neg-txt' : ''}">${eur(r.profit)}</b></td><td class="r num muted">${r.planned != null ? eur(r.planned) : '—'}</td><td class="r num"><span class="pill ${r.profit < 0 ? 'bad' : r.planned != null && r.profit < r.planned - 0.01 ? 'warn' : 'ok'}">${pctTxt(r2(r.margin))}</span></td><td><span class="pill ${PAYSTATE[m.state][1]}">${PAYSTATE[m.state][0]}</span></td></tr>`).join('')}
      <tr class="tot"><td colspan="2"><b>Total</b></td><td class="r num"><b>${eur(t.rev)}</b></td><td class="r num"><b>${eur(t.cost)}</b></td><td class="r num"><b>${eur(t.profit)}</b></td><td class="r num muted">${eur(t.planned)}</td><td class="r num"><b>${t.rev ? pctTxt(r2(t.profit / t.rev * 100)) : '—'}</b></td><td></td></tr>
    </tbody></table></div>
    <p class="hint muted" style="margin:0">Custo real = filamento das impressões registadas (incluindo as falhadas, ao preço de cada bobine) + energia e desgaste das horas reais + mão de obra e extras do orçamento + materiais do stock gastos. Encomendas ordenadas da menor para a maior margem.</p></section>`;
}
function moneyPanel(o){
  const m = orderMoney(o), [pl, pc] = PAYSTATE[m.state];
  const pays = [...(o.payments || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const next = m.adjDue > 0 ? m.adjDue : m.due;
  return `<section class="panel money"><div class="panel-h"><h3>Pagamentos</h3><span class="pill ${pc}">${pl}</span></div>
    <div class="ostrip"><div><span class="eyebrow">Total</span><b class="num">${eur(m.total)}</b></div><div><span class="eyebrow">Recebido</span><b class="num">${eur(m.paid)}</b></div><div><span class="eyebrow">Em dívida</span><b class="num ${m.due > 0 ? 'due' : ''}">${eur(m.due)}</b></div><div><span class="eyebrow">Combinado</span><b class="num" style="font-size:.85rem">${m.ps.pAdj >= 100 ? 'Tudo na adjudicação' : m.ps.pAdj <= 0 ? 'Tudo na entrega' : `${pctTxt(m.ps.pAdj)} adjudicação · ${pctTxt(m.ps.pEnt)} entrega`}</b></div></div>
    ${pays.length ? `<ul class="alerts">${pays.map(p => `<li><span class="pill ok">${esc(p.kind === 'adjudicacao' ? 'Adjudicação' : p.kind === 'entrega' ? 'Entrega' : 'Pagamento')}</span><div class="txt"><b class="num">${eur(p.amount)}</b> · ${esc(p.method || '')}<small>${fmtDate(p.date)}${p.note ? ' · ' + esc(p.note) : ''}</small></div><button type="button" class="btn ghost sm danger" data-act="pay-rm" data-id="${p.id}">Apagar</button></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">Ainda não registou pagamentos.</p>'}
    ${m.due > 0 ? `<div class="actions">${m.adjDue > 0 && m.ps.pAdj > 0 && m.ps.pAdj < 100 ? `<button type="button" class="btn sm" data-act="pay-quick" data-kind="adjudicacao" data-v="${m.adjDue}">Recebi a adjudicação (${eur(m.adjDue)})</button>` : ''}<button type="button" class="btn sm" data-act="pay-quick" data-kind="${m.paid > 0 || m.ps.pAdj <= 0 ? 'entrega' : 'adjudicacao'}" data-v="${m.due}">Recebi ${m.paid > 0 ? 'o restante' : 'tudo'} (${eur(m.due)})</button></div>
    <div class="row pay-add">${F('pa-date', 'Data', inp('pa-date', today(), 'date'))}${F('pa-amount', 'Valor (€)', inp('pa-amount', next, 'number', 'min="0" step="0.01"'))}${F('pa-method', 'Forma', sel('pa-method', PMETHODS.map(x => [x, x]), 'Transferência'))}${F('pa-note', 'Nota', inp('pa-note', '', 'text', 'placeholder="opcional"'))}<div class="field"><label>&nbsp;</label><button type="button" class="btn" data-act="pay-add">Registar pagamento</button></div></div>` : ''}
    <div class="row">${F('o-inv', 'Nº da fatura', inp('o-inv', o.invoice || '', 'text', 'placeholder="emitida no seu programa de faturação"'))}${F('o-invdate', 'Data da fatura', inp('o-invdate', o.invoiceDate || '', 'date'))}</div>
    <p class="hint muted" style="margin:0">As faturas têm de ser emitidas num programa certificado pela AT; aqui só fica o número, para controlo.</p>
  </section>`;
}
function resultPanel(o){
  const r = orderResult(o), L = (l, v, cls = '') => `<div class="l ${cls}"><span>${l}</span><span>${v}</span></div>`;
  return `<section class="panel"><div class="panel-h"><h3>Lucro real</h3>${r.nJobs ? `<span class="pill ${r.profit < 0 ? 'bad' : r.planned != null && r.profit < r.planned - 0.01 ? 'warn' : 'ok'}">${pctTxt(r2(r.margin))} de margem</span>` : ''}</div>
    ${r.nJobs ? `<div class="sum result">${L('Valor sem IVA', eur(r.revenue))}${L('Filamento gasto', '−' + eur(r.mat), 'sub')}${L('Energia e desgaste', '−' + eur(r.energy + r.wear), 'sub')}${L('Mão de obra (do orçamento)', '−' + eur(r.labor), 'sub')}${r.extras ? L('Extras e outros custos', '−' + eur(r.extras), 'sub') : ''}${r.stockCost ? L('Materiais do stock', '−' + eur(r.stockCost), 'sub') : ''}<hr>${L('Lucro real', eur(r.profit), r.profit < 0 ? 'neg total' : 'total')}${r.planned != null ? L('Lucro previsto no orçamento', eur(r.planned), 'sub') : ''}${r.nFail ? L(`Custo das ${r.nFail} impressões falhadas`, eur(r.failed), 'neg') : ''}</div>
      <p class="hint muted" style="margin:0">Conta com as ${r.nJobs} impressões registadas nesta encomenda (incluindo as falhadas), ao custo real de cada bobine.</p>` : '<p class="muted" style="margin:0">Aparece quando registar impressões desta encomenda.</p>'}
  </section>`;
}
async function addPayment(o, pay){
  o = cp(o); o.payments = (o.payments || []).concat({id:uid(), date:pay.date || today(), amount:r2(pay.amount), method:pay.method || 'Transferência', kind:pay.kind || '', note:pay.note || ''});
  await put('orders', o); return o;
}

// passos de acabamento de cada linha, para assinalar
function finHtml(o, stt){
  return `<div class="fin-list">${stt.fin.map(f => { const sd = f.it.stepsDone || {};
    return `<div class="fin"><div class="fin-h"><b>${esc(f.it.desc)}</b> <span class="muted">× ${f.it.qty}</span>${isArt(f.it) ? ' <span class="pill info">Artigo</span>' : ''}<span class="pill ${f.complete ? 'ok' : f.printed ? 'warn' : ''}">${f.complete ? 'Concluído' : f.printed ? `Falta${f.n - f.nDone > 1 ? 'm' : ''} ${f.n - f.nDone} passo${f.n - f.nDone > 1 ? 's' : ''}` : 'Ainda a imprimir'}</span></div>
      <div class="fin-steps">${f.it.steps.map(t => `<label class="check"><input type="checkbox" data-act="step-tog" data-o="${o.id}" data-item="${f.it.id}" data-step="${esc(t.id)}" ${sd[t.id] ? 'checked' : ''}> ${esc(t.name)}${t.min ? ` <small class="muted">${t.min * (+f.it.qty || 1)} min</small>` : ''}</label>`).join('')}</div>
      ${isArt(f.it) && (f.it.mats || []).length ? `<small class="muted">${f.complete ? 'Descontado do stock' : 'Ao concluir desconta do stock'}: ${esc(stockText(f.it.mats.map(m => ({...m, qty:r2(m.qty * f.it.qty)}))))}</small>` : ''}</div>`; }).join('')}</div>`;
}
// materiais dos artigos com a montagem concluída saem do stock (e voltam se desmarcar)
async function asmApply(o){
  const done = (o.items || []).filter(it => isArt(it) && (it.steps || []).length && it.steps.every(t => (it.stepsDone || {})[t.id]));
  const su = done.flatMap(it => usesWithCost(it.mats, +it.qty || 1, o.asmUses));
  await applyStock(o.asmUses, su); o.asmUses = su;
}
async function toggleStep(oid, itemId, stepId, on){
  const cur = orderForm.current && $('#dlg').open && $('#o-closed') ? orderForm.current() : null;
  const o = cur && cur.id === oid ? cur : cp(S.orders.find(x => x.id === oid) || {});
  const it = (o.items || []).find(x => x.id === itemId); if (!it) return;
  it.stepsDone = {...(it.stepsDone || {}), [stepId]:on}; if (!on) delete it.stepsDone[stepId];
  if (cur && cur.id === oid){ await orderForm.save(); orderForm(S.orders.find(x => x.id === oid) || o); }
  else { await asmApply(o); await put('orders', o); }
  const st = orderState(o);
  if (st.status === 'pronta' && on) toast(`Encomenda ${o.number} pronta.`);
}
function orderForm(o){
  o = cp(o); const stt = orderState(o);
  const jobs = S.jobs.filter(j => j.orderId === o.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const [sl, sc] = OSTATUS[stt.status];
  openDlg(`Encomenda ${o.number}`, `
    <div class="ostrip"><div><span class="eyebrow">Cliente</span><b>${esc(clientName(o) || '—')}</b></div><div><span class="eyebrow">Orçamento</span><b class="mono">${esc(o.quoteNumber || '—')}</b></div><div><span class="eyebrow">Total</span><b class="num">${eur(o.total)}</b></div><div><span class="eyebrow">Pagamento</span><b class="num" style="font-size:.85rem">${(() => { const ps = paySplit(o, +o.total || 0); return ps.pAdj >= 100 ? 'Tudo na adjudicação' : ps.pAdj <= 0 ? 'Tudo na entrega' : `${eur(ps.adj)} adjudicação · ${eur(ps.ent)} entrega`; })()}</b></div><div><span class="eyebrow">Estado</span><span class="pill ${sc}">${sl}</span>${stt.late ? ' <span class="pill bad">Atrasada</span>' : ''}</div></div>
    <div class="row">${F('o-date', 'Data da encomenda', inp('o-date', o.date, 'date'))}${F('o-due', 'Prazo de entrega', inp('o-due', o.due, 'date'))}${F('o-closed', 'Estado', sel('o-closed', [['', 'Automático (pela produção)'], ['entregue', 'Entregue ao cliente'], ['cancelada', 'Cancelada']], o.closed || ''))}</div>
    ${stt.items.some(i => +i.qty > 0) ? '' : '<!--'}<div class="tbl-wrap"><table><thead><tr><th></th><th>Peça</th><th class="r">Qtd.</th><th class="r">Feitas</th><th class="r">Planeadas</th><th class="r">Por planear</th><th style="width:120px">Progresso</th></tr></thead><tbody>
      ${stt.items.filter(i => +i.qty > 0).map(i => `<tr><td style="width:48px">${thumbImg(i.thumb, 36)}</td><td>${esc(i.desc)}${i.ref ? ` <small class="muted mono">${esc(i.ref)}</small>` : ''}<br><small class="muted">${filsOf(i).length > 1 ? filsOf(i).map(f => swatch(matHex(f.mat) || f.hex)).join('') + ' ' : ''}${esc(filsText(i))}</small></td><td class="r num">${i.qty}</td><td class="r num">${i.done}</td><td class="r num">${i.planned}</td><td class="r num">${i.toPlan ? `<b>${i.toPlan}</b>` : '0'}</td><td><div class="bar"><i class="${i.done >= i.qty ? '' : 'info'}" style="width:${Math.min(100, i.done / (i.qty || 1) * 100)}%"></i></div></td></tr>`).join('')}
    </tbody></table></div>${stt.items.some(i => +i.qty > 0) ? '' : '-->'}
    ${stockLinesHtml(o)}
    ${stt.fin.length ? `<h3>Acabamento e montagem</h3>${finHtml(o, stt)}` : ''}
    ${o.repair ? `<div class="hint">Reimpressão da reclamação <button type="button" class="linkbtn" data-act="edit-claim" data-id="${o.repair}">${esc((S.claims.find(c => c.id === o.repair) || {}).number || '')}</button>: sem valor para o cliente; o custo entra na reclamação.</div>` : ''}
    ${S.claims.filter(c => c.orderId === o.id).map(c => `<div class="badbox">Reclamação <button type="button" class="linkbtn" data-act="edit-claim" data-id="${c.id}">${esc(c.number)}</button> · ${esc(CKIND[c.kind] || '')} · ${c.status === 'resolvida' ? 'resolvida' : 'aberta'}</div>`).join('')}
    ${o.stock ? `<div class="${o.stockIn ? 'okbox' : 'hint'}">${o.stockIn ? `Ordem de produção para stock: deu entrada no stock a ${fmtDate(o.deliveredAt)}.` : stt.status === 'pronta' ? `Tudo pronto. <button type="button" class="btn sm primary" data-act="stock-in" data-id="${o.id}">Dar entrada no stock</button>` : 'Ordem de produção para stock: quando as peças estiverem impressas e montadas, dê entrada no stock (aqui ou em Artigos prontos).'}</div>` : `<section class="panel ocomm"><div class="panel-h"><h3>Cliente: acompanhamento e envio</h3><div class="actions"><button type="button" class="btn sm" data-act="order-link">${o.share ? 'Link de acompanhamento' : 'Criar link para o cliente'}</button><button type="button" class="btn sm primary" data-act="order-notify">Avisar cliente</button></div></div>
      <div class="row">${F('o-carrier', 'Transportadora', sel('o-carrier', [['', '— (sem envio)'], ...['CTT', 'CTT Expresso', 'DPD', 'GLS', 'Outra'].map(x => [x, x])], (o.ship || {}).carrier || ''))}${F('o-track', 'Código de seguimento', inp('o-track', (o.ship || {}).code || '', 'text', 'placeholder="ex.: RR123456789PT"'))}${F('o-trackurl', 'Link de seguimento (outras transportadoras)', inp('o-trackurl', (o.ship || {}).url || '', 'url', 'placeholder="https://…"'))}</div>
      <p class="muted" style="margin:0;font-size:.82rem">${o.share ? 'O cliente tem o link de acompanhamento; a página atualiza-se sozinha. ' : ''}${(o.notices || []).length ? 'Avisos: ' + o.notices.map(n => `${(NOTICE[n.kind] || n.kind).split(' (')[0]} a ${fmtDT(n.at)}`).join(' · ') : 'Ainda não avisou o cliente.'}</p></section>
    <div class="cols">${moneyPanel(o)}${resultPanel(o)}</div>`}
    <div class="field"><label>Embalagem e materiais da entrega</label>${stockEditor('o', o.packs || [])}<span class="hint">${(o.stockUses || []).length ? `Já descontado do stock na entrega: ${esc(stockText(o.stockUses))}.` : 'São descontados do stock quando a encomenda é marcada como entregue.'}</span></div>
    ${F('o-notes', 'Notas', `<textarea id="o-notes">${esc(o.notes)}</textarea>`)}
    ${jobs.length ? `<h3>Impressões registadas</h3><ul class="alerts">${jobs.map(j => `<li><span class="pill ${j.result === 'sucesso' ? 'ok' : 'bad'}">${j.result === 'sucesso' ? 'OK' : 'Falha'}</span><div class="txt">${esc(j.name)}<small>${fmtDate(j.date)} · ${j.qty || 1} un. · ${hm(j.hours)} · ${num(j.grams)} g</small></div></li>`).join('')}</ul>` : ''}`,
  {wide:true, extra:`<div class="actions"><button type="button" class="btn danger" data-act="del" data-col="orders" data-id="${o.id}">Eliminar</button>${isInternal(o) ? '' : `<button type="button" class="btn" data-act="order-claim">Reclamação</button>`}<button type="button" class="btn" data-act="order-pdf" data-kind="encomenda">PDF da encomenda</button><button type="button" class="btn" data-act="order-pdf" data-kind="entrega">Comprovativo de entrega</button><button type="button" class="btn" data-act="olabels" data-id="${o.id}">Etiquetas</button>${stt.toPlan && stt.open ? `<button type="button" class="btn" data-act="plan-order" data-id="${o.id}">Planear produção</button>` : ''}</div>`,
   handler: async () => { await orderForm.save(); closeDlg(); toast('Encomenda guardada.'); }});
  orderForm.save = async () => {
    const closed = val('o-closed');
    Object.assign(o, {date:val('o-date'), due:val('o-due'), closed, notes:val('o-notes').trim()});
    if ($('#o-inv')) Object.assign(o, {invoice:val('o-inv').trim(), invoiceDate:val('o-invdate')});
    if ($('#o-track')){ const code = val('o-track').trim(); if (code) o.ship = {carrier:val('o-carrier') || '', code, url:val('o-trackurl').trim(), at:(o.ship && o.ship.code === code && o.ship.at) || today()}; else delete o.ship; }
    { const fresh = S.orders.find(x => x.id === o.id); if (fresh){ o.fromStock = fresh.fromStock; o.notices = fresh.notices; o.share = fresh.share; } }
    if (closed === 'entregue' && !o.deliveredAt) o.deliveredAt = today();
    if (closed !== 'entregue') o.deliveredAt = o.deliveredAt && closed === '' ? '' : o.deliveredAt;
    o.packs = readStock('o');
    const su = closed === 'entregue' ? usesWithCost(o.packs, 1, o.stockUses) : [];
    await applyStock(o.stockUses, su); o.stockUses = su;
    await asmApply(o);
    await put('orders', o); return o;
  };
  orderForm.current = () => o;
}

function spoolOptsFor(mat, need){
  const type = matType(mat);
  const list = S.spools.filter(s => spoolRemain(s) > 0).sort((a, b) => (b.material === type) - (a.material === type) || spoolRemain(b) - spoolRemain(a));
  return [['', 'Decidir na altura']].concat(list.map(s => ['' + s.id, `${s.serial ? s.serial + ' · ' : ''}${spoolLabel(s)} — ${num(spoolRemain(s))} g${need && spoolRemain(s) < need ? ' (insuficiente)' : ''}`]));
}
function defaultSpool(mat, need, hex){
  if (mat && mat.startsWith('s:') && S.spools.some(s => s.id === mat.slice(2))) return mat.slice(2);
  const s = bestSpool(matType(mat), hex, need);
  return s && spoolRemain(s) >= need ? s.id : '';
}
const activePrinters = () => S.printers.filter(p => p.status !== 'parada');

// total de peças individuais a produzir, somando todos os artigos (e peças soltas) da encomenda
function piecesSummary(units){
  const g = {};
  units.forEach(u => { const v = u.variant, k = (u.partId || u.desc) + (v ? '|' + v.id : ''), pp = S.parts.find(x => x.id === u.partId), it = g[k] = g[k] || {name:(pp ? pp.name : u.desc) + (v ? ' — ' + v.name : ''), note:v ? v.note : '', thumb:u.thumb || (pp && pp.thumb) || '', qty:0, grams:0, hours:0, from:{}};
    const q = u.toPlan ?? u.qty; it.qty += q; it.grams += sumG(filsOf(u)) * q; it.hours += (+u.hours || 0) * q;
    const art = u.parentId ? (u.desc.split(' · ').slice(1).join(' · ') || 'artigo') : 'peça solta'; it.from[art] = (it.from[art] || 0) + q; });
  const rows = Object.values(g).sort((a, b) => b.qty - a.qty), tot = rows.reduce((a, r) => a + r.qty, 0);
  return `<div class="pl-sum"><div class="pl-sum-h"><b>Peças a produzir</b><span class="muted">${tot} peça${tot === 1 ? '' : 's'} · ${rows.length} tipo${rows.length === 1 ? '' : 's'}</span></div>
    <div class="tbl-wrap"><table><thead><tr><th>Peça</th><th class="r">Quantidade</th><th>Para</th><th class="r">Filamento</th><th class="r">Tempo</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${thumbImg(r.thumb, 28)} <b>${esc(r.name)}</b>${r.note ? `<br><small class="muted">Cores: ${esc(r.note)}</small>` : ''}</td><td class="r num"><b>${r.qty}</b></td><td class="muted">${Object.entries(r.from).map(([k, v]) => `${esc(k)} (${v})`).join(', ')}</td><td class="r num">${num(r.grams, 0)} g</td><td class="r num">${hm(r.hours)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}
function planOrderDlg(o){
  const stt = orderState(o), items = stt.items.filter(i => i.toPlan > 0);
  if (!items.length){ toast('Esta encomenda já está toda planeada.'); return; }
  if (!activePrinters().length){ toast('Não há impressoras ativas. Adicione ou ative uma impressora.'); return; }
  const pOpts = [['auto', 'Distribuir pelas impressoras livres']].concat(activePrinters().map(p => [p.id, p.name]));
  openDlg(`Planear ${o.number}`, `
    <p style="margin:0">${esc(clientName(o) || 'Sem cliente')} · prazo <b>${fmtDate(o.due)}</b>. Indique quantas unidades cabem em cada impressão (placa): são criadas as impressões necessárias e colocadas na fila de cada impressora.</p>
    ${piecesSummary(items)}
    <div class="row">${F('pl-start', 'Começar a partir de', inp('pl-start', localDT(roundUp15(new Date())), 'datetime-local'))}</div>
    <div class="items">${items.map(i => `<div class="plrow" data-id="${i.id}">
      <div class="qi-name">${thumbImg(i.thumb)}<div><b>${esc(i.desc)}</b><small>${i.toPlan} un. por planear · ${filsOf(i).length > 1 ? filsOf(i).length + ' filamentos · ' : ''}${num(sumG(filsOf(i)), 1)} g · ${hm(i.hours)} por unidade</small></div></div>
      ${F('pl-per-' + i.id, 'Unid. por impressão', inp('pl-per-' + i.id, Math.min(i.toPlan, Math.max(1, Math.floor(8 / Math.max(i.hours, .1)))), 'number', `min="1" max="${i.toPlan}" step="1"`))}
      ${F('pl-pr-' + i.id, 'Impressora', sel('pl-pr-' + i.id, pOpts, o.printerId && activePrinters().some(p => p.id === o.printerId) && items.length === 1 ? o.printerId : 'auto'))}
      <div class="field pl-fils${filsOf(i).length > 1 ? ' multi' : ''}"><label>${filsOf(i).length > 1 ? 'Bobines' : 'Bobine'}</label>${filsOf(i).map((f, k) => `<div class="qf">${swatch(matHex(f.mat) || f.hex)}${sel(`pl-sp-${i.id}-${k}`, spoolOptsFor(f.mat, f.grams * i.toPlan), defaultSpool(f.mat, f.grams * i.toPlan, f.hex))}<button type="button" class="btn ghost sm scan-btn" data-act="scan-sel" data-sel="pl-sp-${i.id}-${k}" aria-label="Ler o código da bobine com a câmara">${SCAN_ICON}</button>${filsOf(i).length > 1 ? `<span class="num muted">${num(f.grams, 1)} g/un.</span>` : ''}</div>`).join('')}</div>
    </div>`).join('')}</div>
    <div class="sum" id="pl-out"></div>`,
  {wide:true, submit:'Criar planeamento',
   input: () => {
    const e = buildPlan(o, items);
    const last = e.reduce((m, x) => { const t = planEnd(x); return t > m ? t : m; }, new Date(0));
    const lateBy = o.due && ymd(last) > o.due, short = filShortage(e);
    $('#pl-out').innerHTML = `<div class="l"><span>Impressões a criar</span><span>${e.length}</span></div><div class="l"><span>Tempo total de máquina</span><span>${hm(e.reduce((a, x) => a + x.hours, 0))}</span></div><div class="l"><span>Conclusão prevista</span><span>${e.length ? fmtDT(localDT(last)) : '—'}</span></div>${lateBy ? '<div class="l neg"><span>Termina depois do prazo de entrega</span><span></span></div>' : ''}${short.length ? '<div class="l neg"><span><b>Filamento insuficiente para a fila</b></span><span></span></div>' + shortHtml(short) : ''}${shopHours().on ? `<div class="l muted"><span>Só começam impressões no horário da oficina (Definições)</span><span></span></div>` : ''}`;
   },
   handler: async () => {
    const e = buildPlan(o, items);
    for (const x of e) await put('plan', x);
    closeDlg(); toast(`${e.length} impressões planeadas.`); location.hash = '#producao';
  }});
}
function buildPlan(o, items){
  const start = val('pl-start') ? new Date(val('pl-start')) : new Date();
  const free = {}; activePrinters().forEach(p => free[p.id] = nextFree(p.id, start));
  const out = [];
  items.forEach(i => {
    const per = Math.max(1, Math.round(numv('pl-per-' + i.id))), fixed = val('pl-pr-' + i.id);
    const spools = filsOf(i).map((f, k) => val(`pl-sp-${i.id}-${k}`));
    let left = i.toPlan;
    while (left > 0){
      const q = Math.min(per, left);
      const pid = fixed !== 'auto' && free[fixed] ? fixed : Object.keys(free).sort((a, b) => free[a] - free[b])[0];
      const fl = filsOf(i).map((f, k) => ({mat:f.mat, hex:f.hex, grams:r2(f.grams * q), spoolId:spools[k] || ''}));
      const e = withFils({id:uid(), orderId:o.id, orderNumber:o.number, itemId:i.id, partId:i.partId || '', desc:i.desc, thumb:'', printerId:pid,
        qty:q, hours:r2(i.hours * q), start:localDT(free[pid]), status:'planeada', notes:''}, fl);
      e.spoolId = fl[0] ? fl[0].spoolId : '';
      free[pid] = nextStart(roundUp15(planEnd(e))); out.push(e); left -= q;
    }
  });
  return out;
}

function planForm(p){
  const isNew = !p;
  if (!S.printers.length){ toast('Adicione primeiro uma impressora.'); return; }
  p = p ? cp(p) : (() => { const pid = (activePrinters()[0] || S.printers[0]).id; return {id:uid(), orderId:'', orderNumber:'', itemId:'', partId:'', desc:'', printerId:pid, spoolId:'', mat:'', qty:1, grams:0, hours:0, start:localDT(nextFree(pid)), status:'planeada', notes:''}; })();
  const ord = p.orderId && S.orders.find(o => o.id === p.orderId);
  let lastPart = p.partId;
  openDlg(isNew ? 'Nova impressão planeada' : 'Impressão planeada', `
    ${ord ? `<p style="margin:0">Encomenda <b class="mono">${esc(ord.number)}</b> · ${esc(clientName(ord) || 'sem cliente')} · prazo ${fmtDate(ord.due)}</p>` : `<div class="row">${F('pf-part', 'Peça do catálogo', `<select id="pf-part"><option value="">— Escolher —</option>${[...S.parts].sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(x => `<option value="${x.id}" ${x.id === p.partId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`)}</div>`}
    ${printInfoHtml(p.partId)}
    <div class="row">${F('pf-desc', 'Descrição', inp('pf-desc', p.desc))}${F('pf-qty', 'Unidades', inp('pf-qty', p.qty, 'number', 'min="1" step="1"'))}${F('pf-status', 'Estado', sel('pf-status', Object.entries(PSTATUS).map(([k, [l]]) => [k, l]), p.status))}</div>
    <div class="row">${F('pf-printer', 'Impressora', sel('pf-printer', S.printers.map(x => [x.id, x.name + (x.status === 'parada' ? ' (parada)' : '')]), p.printerId))}${F('pf-start', 'Início', inp('pf-start', p.start, 'datetime-local'))}</div>
    <div class="row">${hmInputs('pf', p.hours, 'Duração')}</div>
    <div class="field"><label>Filamentos desta impressão (até ${MAXF})</label>${filEditor('pf', filsOf(p), 'spool')}</div>
    ${F('pf-notes', 'Notas', `<textarea id="pf-notes">${esc(p.notes)}</textarea>`)}
    <p class="muted" id="pf-end" style="margin:0"></p>`,
  {extra: isNew ? '' : `<div class="actions"><button type="button" class="btn danger" data-act="del" data-col="plan" data-id="${p.id}">Eliminar</button></div>`,
   input: () => {
    const pid = val('pf-part');
    if (pid && pid !== lastPart){ const x = S.parts.find(y => y.id === pid); if (x){ const q = Math.max(1, numv('pf-qty')); $('#pf-desc').value = x.name; setHM('pf', x.hours * q); setFils('pf', filsToSpools(filsOf(x), q)); } }
    filsUpdated('pf');
    lastPart = pid;
    const st0 = val('pf-start'); $('#pf-end').textContent = st0 ? `Termina: ${fmtDT(localDT(new Date(new Date(st0).getTime() + readHM('pf') * 3600e3)))}` : '';
   },
   handler: async () => {
    if (!val('pf-desc').trim()){ toast('Indique a descrição.'); return; }
    if (!val('pf-start')){ toast('Indique o início.'); return; }
    Object.assign(p, {desc:val('pf-desc').trim(), qty:Math.max(1, Math.round(numv('pf-qty'))), status:val('pf-status'), printerId:val('pf-printer'), start:val('pf-start'), hours:readHM('pf'), notes:val('pf-notes').trim()}, withFils({}, readFils('pf')));
    p.spoolId = (p.fils[0] || {}).spoolId || '';
    if (!ord && val('pf-part')) p.partId = val('pf-part');
    await put('plan', p); closeDlg(); toast('Planeamento guardado.');
  }});
}
async function startPlan(p){
  const c = cp(p); c.status = 'a_imprimir'; const now = new Date(); now.setSeconds(0, 0); c.start = localDT(now);
  await put('plan', c); await pushQueue(c.printerId, c);
  toast(`${c.desc} a imprimir.`);
}
// empurra para a frente as impressões planeadas que ficariam sobrepostas
async function pushQueue(printerId, changed){
  const list = S.plan.filter(x => x.printerId === printerId && activePlan(x)).map(x => x.id === changed.id ? changed : x).sort((a, b) => a.start.localeCompare(b.start));
  if (!list.some(x => x.id === changed.id)) list.push(changed);
  list.sort((a, b) => (a.status === 'a_imprimir' ? 0 : 1) - (b.status === 'a_imprimir' ? 0 : 1) || a.start.localeCompare(b.start));
  let t = null;
  for (const x of list){
    if (t && new Date(x.start) < t && x.status === 'planeada' && x.id !== changed.id){ const c = cp(x); c.start = localDT(nextStart(roundUp15(t))); await put('plan', c); t = planEnd(c); }
    else { const e = planEnd(x); t = !t || e > t ? e : t; }
  }
}
async function compactQueue(printerId){
  const list = S.plan.filter(x => x.printerId === printerId && activePlan(x));
  const running = list.filter(x => x.status === 'a_imprimir');
  let t = nextStart(roundUp15(running.reduce((m, x) => { const e = planEnd(x); return e > m ? e : m; }, new Date())));
  let n = 0;
  for (const x of list.filter(x => x.status === 'planeada').sort((a, b) => a.start.localeCompare(b.start))){
    const s = localDT(t); if (s !== x.start){ const c = cp(x); c.start = s; await put('plan', c); n++; }
    t = nextStart(roundUp15(planEnd({...x, start:s})));
  }
  toast(n ? `Fila reorganizada (${n} ${n === 1 ? 'impressão' : 'impressões'}).` : 'A fila já está seguida.');
}
function finishPlan(p){
  const ord = p.orderId && S.orders.find(o => o.id === p.orderId);
  const uses = filsOf(p).map(f => ({spoolId:f.spoolId && S.spools.some(s => s.id === f.spoolId) ? f.spoolId : defaultSpool(f.mat, f.grams, f.hex), grams:f.grams}));
  jobForm(null, {name:p.desc + (p.qty > 1 ? ` ×${p.qty}` : ''), partId:p.partId || '', qty:p.qty, printerId:p.printerId, uses, spoolId:(uses[0] || {}).spoolId || '', grams:r2(sumG(uses)), hours:p.hours,
    clientId:ord ? ord.clientId || '' : '', client:ord ? clientName(ord) : '', orderId:p.orderId || '', itemId:p.itemId || '', planId:p.id, quoteId:ord ? ord.quoteId || '' : ''});
}

/* ---------- vistas: encomendas e produção ---------- */
function vOrders(){ return vOrdersMain() + claimsPanel(); }
function vOrdersMain(){
  const f = st.oFilter;
  const rows = S.orders.map(o => ({o, s:orderState(o)})).filter(({s}) => f === 'todas' || (f === 'curso' ? s.open : s.status === f))
    .sort((a, b) => (a.o.due || '9').localeCompare(b.o.due || '9'));
  const toConvert = S.quotes.filter(q => q.status === 'aceite' && !orderOf(q));
  const chip = (v, l) => `<button class="chip" data-act="filter" data-k="oFilter" data-v="${v}" aria-pressed="${f === v}">${l}</button>`;
  const openVal = S.orders.filter(o => orderState(o).open).reduce((a, o) => a + (+o.total || 0), 0);
  const dueAll = S.orders.filter(o => orderState(o).status !== 'cancelada').reduce((a, o) => a + orderMoney(o).due, 0);
  return `<div class="head"><div><div class="eyebrow">Vendas</div><h1>Encomendas</h1><p>Em curso: <span class="num">${eur(openVal)}</span> · por receber: <span class="num">${eur(dueAll)}</span></p></div>${S.orders.length ? '<div class="actions"><button class="btn" data-act="olabels">Etiquetas</button></div>' : ''}</div>
    ${toConvert.length ? `<section class="panel"><div class="panel-h"><h2>Orçamentos aceites por converter</h2></div><ul class="alerts">${toConvert.map(q => `<li><span class="pill ok">Aceite</span><div class="txt">${esc(q.number)} · ${esc(clientName(q) || 'sem cliente')}<small>${eur(calcQuote(q).total)} · prazo ${+q.deliveryDays ? q.deliveryDays + ' dias úteis' : 'não definido'}</small></div><button class="btn sm primary" data-act="convert" data-id="${q.id}">Converter em encomenda</button></li>`).join('')}</ul></section>` : ''}
    <div class="chips">${chip('curso', 'Em curso')}${chip('pronta', 'Prontas')}${chip('entregue', 'Entregues')}${chip('cancelada', 'Canceladas')}${chip('todas', 'Todas')}</div>
    ${rows.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Cliente</th><th>Peças</th><th>Prazo</th><th style="width:150px">Produção</th><th>Estado</th><th>Pagamento</th><th class="r">Total</th></tr></thead><tbody>
      ${rows.map(({o, s}) => { const [l, c] = OSTATUS[s.status]; const mo = orderMoney(o), [pl, pc] = PAYSTATE[mo.state]; const dl = o.due ? businessDaysBetween(today(), o.due) : null; return `<tr class="click" data-act="edit-order" data-id="${o.id}" tabindex="0"><td class="num">${esc(o.number)}</td><td>${esc(clientName(o) || '—')}</td><td class="muted">${esc(s.items.map(i => `${i.qty}× ${i.desc}`).join(', '))}</td>
        <td>${fmtDate(o.due)}${s.late ? '<br><span class="pill bad">Atrasada</span>' : s.open && dl !== null && dl <= 2 ? `<br><span class="pill warn">${dl === 0 ? 'Hoje' : dl + ' dias úteis'}</span>` : ''}</td>
        <td><div class="bar"><i class="${s.done >= s.total ? '' : 'info'}" style="width:${s.pct * 100}%"></i></div><small class="muted num">${s.done}/${s.total} un.${s.toPlan && s.open ? ` · ${s.toPlan} por planear` : ''}</small></td><td><span class="pill ${c}">${l}</span></td><td><span class="pill ${pc}">${pl}</span>${mo.due > 0 && mo.paid > 0 ? `<br><small class="muted num">faltam ${eur(mo.due)}</small>` : ''}${o.invoice ? `<br><small class="muted">Fatura ${esc(o.invoice)}</small>` : ''}</td><td class="r num"><b>${eur(o.total)}</b></td></tr>`; }).join('')}
    </tbody></table></div>` : `<div class="empty">${S.orders.length ? 'Nenhuma encomenda neste filtro.' : 'Ainda não há encomendas. Quando um orçamento for aceite, converta-o em encomenda a partir do próprio orçamento.'}</div>`}`;
}

function gantt(){
  const days = st.gDays, start = new Date(); start.setHours(0, 0, 0, 0);
  const span = days * 86400e3, end = new Date(start.getTime() + span), now = new Date();
  const pos = d => (d - start) / span * 100;
  const dayMarks = Array.from({length:days}, (_, i) => new Date(start.getTime() + i * 86400e3));
  const hourStep = days === 1 ? 2 : days <= 3 ? 6 : 12;
  const ticks = []; for (let h = 0; h < days * 24; h += hourStep) if (h % 24) ticks.push(h);
  const h = shopHours(); let off = '';
  if (h.on) dayMarks.forEach(d => { const seg = (a, b) => { off += `<i class="g-off" style="left:${pos(new Date(d.getTime() + a * 60e3))}%;width:${(b - a) * 60e3 / span * 100}%"></i>`; };
    if (!h.days.includes(d.getDay())) seg(0, 1440); else { if (h.a > 0) seg(0, h.a); if (h.b < 1440) seg(h.b, 1440); } });
  const lanes = S.printers.map(pr => {
    const items = S.plan.filter(p => p.printerId === pr.id && p.start).map(p => ({p, s:new Date(p.start), e:planEnd(p)})).filter(x => x.e > start && x.s < end).sort((a, b) => a.s - b.s);
    const act = items.filter(x => activePlan(x.p)); const over = new Set();
    for (let i = 1; i < act.length; i++) if (act[i].s < act[i - 1].e - 60e3){ over.add(act[i].p.id); over.add(act[i - 1].p.id); }
    return `<div class="g-lane"><div class="g-name">${esc(pr.name)}${pr.status === 'parada' ? '<small>parada</small>' : ''}</div><div class="g-track" data-pid="${pr.id}">
      ${off}${dayMarks.map(d => `<i class="g-sep" style="left:${pos(d)}%"></i>`).join('')}
      ${items.map(({p, s, e}) => { const l = Math.max(0, pos(s)), r = Math.min(100, pos(e)); const late = p.status === 'planeada' && s < new Date(now - 30 * 60e3);
        return `<button type="button" class="g-bar ${p.status}${over.has(p.id) ? ' overlap' : ''}${late ? ' late' : ''}" style="left:${l}%;width:${Math.max(.6, r - l)}%" data-act="edit-plan" data-id="${p.id}" title="${esc(`${p.desc} ×${p.qty} · ${fmtDT(p.start)} → ${fmtT(e)} · ${PSTATUS[p.status][0]}${p.orderNumber ? ' · ' + p.orderNumber : ''}`)}"><b>${esc(p.desc)}${p.qty > 1 ? ' ×' + p.qty : ''}</b><span>${fmtT(s)}–${fmtT(e)}${p.orderNumber ? ' · ' + esc(p.orderNumber) : ''}</span></button>`; }).join('')}
      ${now > start && now < end ? `<i class="g-now" style="left:${pos(now)}%"></i>` : ''}
    </div></div>`;
  }).join('');
  return `<div class="gantt"><div class="g-inner" data-start="${start.getTime()}" data-span="${span}">
    <div class="g-lane g-head"><div class="g-name"></div><div class="g-track">${dayMarks.map((d, i) => `<span class="g-day" style="left:${pos(d)}%;width:${100 / days}%">${i === 0 ? 'Hoje' : d.toLocaleDateString('pt-PT', {weekday:'short', day:'2-digit', month:'2-digit'})}</span>`).join('')}${ticks.map(h => `<span class="g-tick" style="left:${h / (days * 24) * 100}%">${String(h % 24).padStart(2, '0')}h</span>`).join('')}</div></div>
    ${lanes || '<div class="empty">Adicione impressoras para planear a produção.</div>'}
  </div></div>`;
}
function finPanel(){
  const list = S.orders.map(o => ({o, s:orderState(o)})).filter(({s}) => s.open && s.fin.some(f => !f.complete && (f.printed || f.nDone)));
  if (!list.length) return '';
  return `<section class="panel"><div class="panel-h"><div><h2>Acabamento e montagem</h2><small class="muted">Linhas já impressas (ou começadas) com passos por fazer. Assinale cada passo quando estiver feito.</small></div></div>
    ${list.map(({o, s}) => `<div class="fin-order"><div class="fin-oh"><button type="button" class="linkbtn mono" data-act="edit-order" data-id="${o.id}"><b>${esc(o.number)}</b></button> ${esc(clientName(o) || 'Sem cliente')} <small class="muted">· prazo ${fmtDate(o.due)}</small></div>${finHtml(o, {fin:s.fin.filter(f => !f.complete && (f.printed || f.nDone))})}</div>`).join('')}
  </section>`;
}
function filQueuePanel(){
  const {sp, mat} = reservations();
  const rows = Object.entries(sp).map(([id, g]) => { const s = S.spools.find(x => x.id === id); return {s, g, have:spoolRemain(s)}; }).sort((a, b) => (b.g - b.have) - (a.g - a.have));
  const mrows = Object.values(mat);
  if (!rows.length && !mrows.length) return '';
  const short = filShortage(), buy = {};
  short.filter(r => r.buy > .5).forEach(r => { const k = r.label.replace(' (sem bobine escolhida)', ''); (buy[k] = buy[k] || {hex:r.hex, g:0}).g += r.buy; });
  return `<section class="panel"><div class="panel-h"><div><h2>Filamento para a fila</h2><small class="muted">O que as impressões planeadas vão gastar, comparado com o que resta nas bobines.</small></div>${Object.keys(buy).length ? '<button class="btn sm" data-act="new-purchase">Registar compra</button>' : ''}</div>
    <div class="tbl-wrap"><table><thead><tr><th>Bobine</th><th class="r">Reservado</th><th class="r">Restante</th><th class="r">Depois da fila</th></tr></thead><tbody>
    ${rows.map(({s, g, have}) => `<tr><td>${swatch(s.hex)} ${esc(spoolLabel(s))}</td><td class="r num">${num(g)} g</td><td class="r num">${num(have)} g</td><td class="r num ${g > have + .5 ? 'neg-txt' : ''}">${num(have - g)} g</td></tr>`).join('')}
    ${mrows.map(m => `<tr><td>${swatch(m.hex)} ${esc(m.label)} <small class="muted">sem bobine escolhida</small></td><td class="r num">${num(m.g)} g</td><td class="r muted">—</td><td></td></tr>`).join('')}
    </tbody></table></div>
    ${Object.keys(buy).length ? `<div class="buy"><b>Comprar</b><ul>${Object.entries(buy).map(([k, v]) => `<li>${swatch(v.hex)} ${esc(k)}: faltam <b class="num">${num(v.g)} g</b> (${Math.ceil(v.g / 1000)} bobine${Math.ceil(v.g / 1000) > 1 ? 's' : ''} de 1 kg)</li>`).join('')}</ul></div>`
      : short.length ? `<p class="muted" style="margin:0">${short.map(shortTxt).join('<br>')}. Troque a bobine nas impressões planeadas.</p>` : '<p class="muted" style="margin:0">Há filamento suficiente para toda a fila.</p>'}
  </section>`;
}
function vProduction(){
  const pend = S.orders.map(o => ({o, s:orderState(o)})).filter(x => x.s.open && x.s.toPlan > 0).sort((a, b) => (a.o.due || '9').localeCompare(b.o.due || '9'));
  const now = new Date();
  const queue = S.printers.map(pr => {
    const list = S.plan.filter(p => p.printerId === pr.id && activePlan(p)).sort((a, b) => (a.status === 'a_imprimir' ? 0 : 1) - (b.status === 'a_imprimir' ? 0 : 1) || a.start.localeCompare(b.start));
    const last = list.reduce((m, p) => { const e = planEnd(p); return e > m ? e : m; }, null);
    return `<section class="panel"><div class="panel-h"><div><h2>${esc(pr.name)}</h2><small class="muted">${list.length ? `Livre a partir de ${fmtDT(localDT(last))}` : 'Sem impressões na fila'}</small></div>${list.length > 1 ? `<button class="btn ghost sm" data-act="compact" data-id="${pr.id}">Seguir a fila</button>` : ''}</div>
      ${list.length ? `<ul class="alerts">${list.map(p => { const e = planEnd(p), [l, c] = PSTATUS[p.status]; const late = p.status === 'planeada' && new Date(p.start) < new Date(now - 30 * 60e3); const sps = filsOf(p).map(f => S.spools.find(s => s.id === f.spoolId)).filter(Boolean);
        return `<li><span class="pill ${late ? 'bad' : c}">${late ? 'Atrasada' : l}</span><div class="txt"><b>${esc(p.desc)}${p.qty > 1 ? ' ×' + p.qty : ''}</b><small>${fmtDT(p.start)} → ${fmtT(e)} · ${hm(p.hours)}${p.orderNumber ? ' · ' + esc(p.orderNumber) : ''}${sps.length ? ' · ' + sps.map(sp => swatch(sp.hex) + esc(spoolLabel(sp))).join(', ') : ''}</small></div>
          <span class="actions">${p.status === 'planeada' ? `<button class="btn sm" data-act="plan-start" data-id="${p.id}">Iniciar</button>` : ''}<button class="btn sm ${p.status === 'a_imprimir' ? 'primary' : ''}" data-act="plan-done" data-id="${p.id}">Registar</button><button class="btn ghost sm" data-act="edit-plan" data-id="${p.id}" aria-label="Editar">Editar</button></span></li>`; }).join('')}</ul>` : ''}
    </section>`;
  }).join('');
  const chip = (v, l) => `<button class="chip" data-act="filter" data-k="gDays" data-v="${v}" aria-pressed="${st.gDays === v}">${l}</button>`;
  const todayJobs = S.jobs.filter(j => j.date === today());
  return `<div class="head"><div><div class="eyebrow">Planeamento e registo</div><h1>Produção</h1><p>${S.plan.filter(activePlan).length} impressões na fila · ${todayJobs.length} registadas hoje · <a href="#hoje">Hoje</a> · <a href="#oficina">Ecrã da oficina</a></p></div>
    <div class="actions"><button class="btn" data-act="new-job">Registar impressão avulsa</button><button class="btn primary" data-act="new-plan">Planear impressão</button></div></div>
    <section class="panel"><div class="panel-h"><h2>Encomendas por planear</h2></div>
      ${pend.length ? `<ul class="alerts">${pend.map(({o, s}) => `<li><span class="pill ${s.late ? 'bad' : 'warn'}">${s.late ? 'Atrasada' : s.toPlan + ' un.'}</span><div class="txt">${esc(o.number)} · ${esc(clientName(o) || 'sem cliente')}<small>Prazo ${fmtDate(o.due)} · ${s.items.filter(i => i.toPlan).map(i => `${i.toPlan}× ${i.desc}`).join(', ')}</small></div><button class="btn sm primary" data-act="plan-order" data-id="${o.id}">Planear</button></li>`).join('')}</ul>` : '<div class="empty">Todas as encomendas em curso estão planeadas.</div>'}
    </section>
    ${finPanel()}
    ${filQueuePanel()}
    <div class="panel-h"><div><h2>Cronograma</h2><small class="muted">Arraste uma impressão planeada para mudar a hora ou a impressora (de 15 em 15 min).</small></div><div class="chips">${chip(1, 'Hoje')}${chip(3, '3 dias')}${chip(7, '7 dias')}</div></div>
    ${gantt()}
    <div class="legend"><span><i class="lg planeada"></i>Planeada</span><span><i class="lg a_imprimir"></i>A imprimir</span><span><i class="lg concluida"></i>Concluída</span><span><i class="lg falhada"></i>Falhada</span>${shopHours().on ? '<span><i class="lg off"></i>Oficina fechada</span>' : ''}<span><i class="lg overlap"></i>Sobreposta</span></div>
    <h2>Fila por impressora</h2>
    <div class="queue">${queue || '<div class="empty">Sem impressoras.</div>'}</div>`;
}

/* ---------- PDF do orçamento ---------- */
/* ---------- imagem própria de peças e artigos (miniatura no orçamento e nos PDFs) ---------- */
const IMGV = {};
function imgPicker(px, img, fallback){
  IMGV[px] = img || '';
  return `<div class="field"><label>Imagem (aparece no orçamento e no PDF)</label><div class="img-pick"><div class="img-prev" id="${px}-img-prev">${imgPrevHtml(px, fallback)}</div>
    <div class="img-btns"><label class="btn sm file-btn">${img ? 'Trocar imagem' : 'Escolher imagem'}<input type="file" id="${px}-img-file" accept="image/*"></label><button type="button" class="btn sm ghost" data-act="img-rm" data-px="${px}" ${img ? '' : 'hidden'}>Remover</button>
    <span class="hint" id="${px}-img-hint">${img ? 'Imagem escolhida por si.' : fallback ? 'Sem imagem própria: usa a imagem do G-code.' : 'Fotografia ou render da peça (JPG, PNG…). É reduzida automaticamente.'}</span></div></div></div>`;
}
imgPicker.fb = {};
function imgPrevHtml(px, fallback){ if (fallback !== undefined) imgPicker.fb[px] = fallback; const src = IMGV[px] || imgPicker.fb[px]; return src ? `<img src="${esc(src)}" alt="">` : '<span class="muted">Sem imagem</span>'; }
function imgRefresh(px){
  $(`#${px}-img-prev`).innerHTML = imgPrevHtml(px);
  const rm = document.querySelector(`[data-act="img-rm"][data-px="${px}"]`); if (rm) rm.hidden = !IMGV[px];
  $(`#${px}-img-hint`).textContent = IMGV[px] ? 'Imagem escolhida por si.' : imgPicker.fb[px] ? 'Sem imagem própria: usa a imagem do G-code.' : 'Fotografia ou render da peça (JPG, PNG…). É reduzida automaticamente.';
  const lab = document.querySelector(`#${px}-img-file`); if (lab) lab.parentElement.firstChild.textContent = IMGV[px] ? 'Trocar imagem' : 'Escolher imagem';
}
/* ---------- ficheiros do catálogo (STL, 3MF…) no Supabase Storage ---------- */
const BUCKET = 'ficheiros', FILESV = {}, FILESNEW = [];
const fsize = n => n > 1048576 ? num(n / 1048576, 1) + ' MB' : num(Math.max(1, n / 1024)) + ' KB';
function filesBox(px, files, ownerId){
  FILESV[px] = cp(files || []); filesBox.owner = ownerId; FILESNEW.length = 0;
  return `<div class="field"><label>Ficheiros (STL, 3MF, STEP…)</label><div class="files-box" id="${px}-files">${filesList(px)}</div>
    <div class="files-act"><label class="btn sm file-btn">Juntar ficheiros<input type="file" id="${px}-fileup" multiple accept=".stl,.3mf,.step,.stp,.obj,.f3d,.scad,.gcode,.bgcode,.zip,model/stl,model/3mf"></label><span class="hint" id="${px}-files-h">Ficam guardados na nuvem, só para quem tem acesso à empresa. Máximo 50 MB por ficheiro.</span></div></div>`;
}
function filesList(px){
  const l = FILESV[px] || [];
  return l.length ? l.map((f, i) => `<div class="file-row"><span class="file-ext">${esc((f.name.split('.').pop() || '').slice(0, 5).toUpperCase())}</span><span class="file-n"><b>${esc(f.name)}</b><small>${fsize(f.size)} · ${fmtDate((f.at || '').slice(0, 10))}</small></span><button type="button" class="btn ghost sm" data-act="file-get" data-px="${px}" data-i="${i}">Descarregar</button><button type="button" class="btn ghost sm danger" data-act="file-rm" data-px="${px}" data-i="${i}">Remover</button></div>`).join('') : '<span class="muted" style="font-size:.85rem">Sem ficheiros.</span>';
}
async function filesUpload(px, list){
  const h = $(`#${px}-files-h`);
  for (const f of list){
    if (f.size > 50 * 1048576){ toast(`${f.name}: tem mais de 50 MB.`); continue; }
    const safe = f.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_').slice(-120);
    const path = `${WS}/${filesBox.owner}/${Date.now().toString(36)}-${safe}`;
    if (h) h.textContent = `A enviar ${f.name}…`;
    const {error} = await sb.storage.from(BUCKET).upload(path, f, {contentType:f.type || 'application/octet-stream', upsert:false});
    if (error){ toast(`Não foi possível enviar ${f.name}: ${error.message}`); continue; }
    FILESV[px].push({name:f.name, path, size:f.size, at:new Date().toISOString()}); FILESNEW.push(path);
  }
  if (h) h.textContent = 'Os ficheiros novos ficam associados quando guardar.';
  $(`#${px}-files`).innerHTML = filesList(px);
}
async function fileGet(f){
  const {data, error} = await sb.storage.from(BUCKET).createSignedUrl(f.path, 120, {download:f.name});
  if (error || !data){ toast('Não foi possível obter o ficheiro.'); return; }
  const a = document.createElement('a'); a.href = data.signedUrl; a.download = f.name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
}
// ao guardar: apaga do armazenamento os ficheiros que foram removidos da lista
async function filesCommit(px, before){
  const keep = new Set((FILESV[px] || []).map(f => f.path)), gone = (before || []).map(f => f.path).filter(x => !keep.has(x));
  FILESNEW.length = 0;
  if (gone.length) await sb.storage.from(BUCKET).remove(gone).catch(() => {});
  return cp(FILESV[px] || []);
}
// ao fechar sem guardar: apaga os que foram enviados nesta janela
function filesAbandon(){ if (FILESNEW.length){ const x = FILESNEW.splice(0); sb.storage.from(BUCKET).remove(x).catch(() => {}); } }
// reduz para no máximo 320 px e JPEG, para não pesar nos orçamentos
function readItemImage(file, px){
  if (!/^image\//.test(file.type)){ toast('Escolha um ficheiro de imagem.'); return; }
  const r = new FileReader();
  r.onload = () => { const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, 320 / img.width, 320 / img.height), cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.width * sc)); cv.height = Math.max(1, Math.round(img.height * sc));
      const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(img, 0, 0, cv.width, cv.height);
      IMGV[px] = cv.toDataURL('image/jpeg', .82); imgRefresh(px);
    };
    img.onerror = () => toast('Não foi possível ler esta imagem.');
    img.src = r.result; };
  r.readAsDataURL(file);
}
function readLogo(file){
  const r = new FileReader();
  r.onload = () => {
    const img = new Image();
    img.onload = () => {
      const max = 600, sc = Math.min(1, max / img.width, 240 / img.height);
      const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(img.width * sc)); cv.height = Math.max(1, Math.round(img.height * sc));
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      let url = cv.toDataURL('image/png');
      if (url.length > 180000){ const c2 = document.createElement('canvas'); c2.width = cv.width; c2.height = cv.height; const x = c2.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c2.width, c2.height); x.drawImage(cv, 0, 0); url = c2.toDataURL('image/jpeg', .85); }
      st.logo = url;
      const keep = {}; document.querySelectorAll('#settings-form input, #settings-form textarea').forEach(i => { if (i.id && i.type !== 'file') keep[i.id] = i.type === 'checkbox' ? i.checked : i.value; });
      render(); Object.entries(keep).forEach(([k, v]) => { const el = document.getElementById(k); if (el){ if (typeof v === 'boolean') el.checked = v; else el.value = v; } });
      toast('Logótipo carregado. Guarde as definições para o manter.');
    };
    img.onerror = () => toast('Não foi possível ler essa imagem.');
    img.src = r.result;
  };
  r.readAsDataURL(file);
}
const JSPDF_SRC = ['vendor/jspdf.umd.min.js'];
let jspdfLoading = null;
function loadScript(src){ return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { s.remove(); rej(new Error('load')); }; document.head.appendChild(s); }); }
async function ensureJsPDF(){
  if (window.jspdf && window.jspdf.jsPDF) return window.jspdf.jsPDF;
  if (!jspdfLoading) jspdfLoading = (async () => { for (const u of JSPDF_SRC){ try{ await loadScript(u); if (window.jspdf) return; }catch(e){} } throw new Error('jspdf'); })();
  try{ await jspdfLoading; }catch(e){ jspdfLoading = null; throw e; }
  return window.jspdf.jsPDF;
}
// o tipo de letra do PDF só tem o alfabeto latino: troca os espaços especiais e sinais que o Intl usa
const pdfT = s => String(s ?? '').replace(/[    ]/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/−/g, '-').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF€—–…•]/g, '');
const hexRgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); const n = m ? parseInt(m[1], 16) : 0x0A7470; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const addDaysStr = (d, n) => { const x = new Date((d || today()) + 'T12:00'); x.setDate(x.getDate() + (+n || 0)); return ymd(x); };
const longDate = d => d ? new Date(d + 'T12:00').toLocaleDateString('pt-PT', {day:'numeric', month:'long', year:'numeric'}) : '—';
const clientMat = code => !code ? '' : code.startsWith('s:') ? (() => { const s = S.spools.find(x => x.id === code.slice(2)); return s ? `${s.material} ${s.color.replace(/\s*\(exemplo\)/, '')}` : ''; })() : ((libFind(code.slice(2)) || {}).name || code.slice(2));

/* ---------- marca Serras3D nos documentos ---------- */
const isBrand = (s = settings()) => (s.docStyle || 'serras3d') === 'serras3d';
const docColor = (s = settings()) => isBrand(s) ? BRAND.amber : s.pdfColor || BRAND.amber;
// símbolo "serra em camadas": dois picos cortados em riscas horizontais (unidades 120 × 100)
// (a forma é a união de dois triângulos; cortar cada um à parte evita pontes de largura zero entre os picos)
const SERRA = [[[0, 100], [40, 26], [86.25, 100]], [[30, 100], [74, 12], [120, 100]]];
function serraBands(){
  const clip = (poly, y, keepBelow) => { const out = []; for (let i = 0; i < poly.length; i++){ const a = poly[i], b = poly[(i + 1) % poly.length], ina = keepBelow ? a[1] >= y : a[1] <= y, inb = keepBelow ? b[1] >= y : b[1] <= y;
    if (ina) out.push(a); if (ina !== inb){ const t = (y - a[1]) / (b[1] - a[1]); out.push([a[0] + t * (b[0] - a[0]), y]); } } return out; };
  const bands = []; for (let y = 12; y <= 92; y += 8) SERRA.forEach(t => { const p = clip(clip(t, y, true), y + 5, false); if (p.length > 2) bands.push(p); });
  return bands;
}
const serraSvg = (color = BRAND.amber, size = 40) => `<svg viewBox="0 0 120 100" width="${size * 1.2}" height="${size}" aria-hidden="true">${serraBands().map(p => `<polygon fill="${color}" points="${p.map(q => q.map(v => +v.toFixed(2)).join(',')).join(' ')}"/>`).join('')}</svg>`;
function pdfSerra(doc, x, y, h, rgb){
  const k = h / 100; doc.setFillColor(...rgb);
  serraBands().forEach(p => { const d = p.slice(1).map((q, i) => [(q[0] - p[i][0]) * k, (q[1] - p[i][1]) * k]); doc.lines(d, x + p[0][0] * k, y + p[0][1] * k, [1, 1], 'F', true); });
}
// logótipo (símbolo + Serras3D + frase); devolve a altura usada
function pdfLockup(doc, x, y, h = 15, mono = false){
  const amber = mono ? [0, 0, 0] : hexRgb(BRAND.amber), ink = mono ? [0, 0, 0] : [11, 12, 15];
  pdfSerra(doc, x, y, h, amber);
  const tx = x + h * 1.2 + h * 0.3, fs = h * 1.75;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(fs); doc.setTextColor(...ink); doc.text(BRAND.name, tx, y + h * 0.62);
  const w = doc.getTextWidth(BRAND.name); doc.setTextColor(...amber); doc.text(BRAND.hl, tx + w, y + h * 0.62);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(h * 0.52); doc.setTextColor(...(mono ? [0, 0, 0] : [61, 58, 52])); doc.text(pdfT(BRAND.tag), tx, y + h * 0.98);
  return h;
}
// cabeçalho comum dos documentos para o cliente
function pdfHeader(doc, s, y, M, W, grey){
  let logoH = 0;
  const brand = isBrand(s);
  if (brand) logoH = pdfLockup(doc, M, y, 15);
  else if (s.logo){ try{ const p = doc.getImageProperties(s.logo); const r = p.width / p.height; let h = 20, w = h * r; if (w > 60){ w = 60; h = w / r; } doc.addImage(s.logo, p.fileType || 'PNG', M, y, w, h); logoH = h; }catch(e){} }
  const comp = [...String(s.cAddress || '').split('\n'), [s.cNif ? 'NIF ' + s.cNif : '', s.cPhone].filter(Boolean).join('  ·  '), [s.cEmail, s.cWeb].filter(Boolean).join('  ·  ')].map(x => x.trim()).filter(Boolean);
  const showName = !brand || (s.company && !/^serras\s*3d$/i.test(s.company.trim()));
  let ty = y + 4;
  if (showName){ doc.setFont('helvetica', 'bold'); doc.setFontSize(brand ? 10 : 13); doc.setTextColor(28, 34, 32); doc.text(pdfT(s.company), W - M, y + (brand ? 4 : 5), {align:'right'}); ty = y + (brand ? 9 : 10.5); }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...grey); comp.forEach((l, i) => doc.text(pdfT(l), W - M, ty + i * 4, {align:'right'}));
  y = Math.max(y + logoH, ty + comp.length * 4 - 2) + 4;
  const acc = hexRgb(docColor(s));
  if (brand){ // riscas finas, como camadas
    doc.setFillColor(...acc); doc.rect(M, y, W - 2 * M, 0.9, 'F'); doc.setFillColor(...acc.map(v => Math.round(v * .35 + 255 * .65))); doc.rect(M, y + 1.6, W - 2 * M, 0.45, 'F');
  } else { doc.setDrawColor(...acc); doc.setLineWidth(0.9); doc.line(M, y, W - M, y); }
  return y + 12;
}
function pdfFooter(doc, s, ref, M, W, H, grey, light){
  const n = doc.getNumberOfPages(), brand = isBrand(s);
  for (let i = 1; i <= n; i++){
    doc.setPage(i); doc.setDrawColor(...light); doc.setLineWidth(0.3); doc.line(M, H - 14, W - M, H - 14);
    let x = M;
    if (brand){ pdfSerra(doc, M, H - 12.4, 3.6, hexRgb(BRAND.amber)); x = M + 6; }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...grey);
    doc.text(pdfT([brand ? 'Serras3D' : s.company, brand && s.company && !/^serras\s*3d$/i.test(s.company.trim()) ? s.company : '', s.cNif ? 'NIF ' + s.cNif : '', s.cWeb || s.cEmail].filter(Boolean).join('  ·  ')), x, H - 9.5);
    doc.text(pdfT(`${ref}  ·  Página ${i} de ${n}`), W - M, H - 9.5, {align:'right'});
  }
}
function quotePdf(jsPDF, q){
  const s = settings(), c = calcQuote(q), cl = S.clients.find(x => x.id === q.clientId) || (q.clientId ? null : q._newClient) || null;
  const doc = new jsPDF({unit:'mm', format:'a4', compress:true});
  const W = 210, H = 297, M = 16, CW = W - 2 * M, BOTTOM = H - 24;
  const acc = hexRgb(docColor(s)), ink = [28, 34, 32], grey = [104, 114, 110], light = [226, 231, 229];
  const T = (txt, x, y, o) => doc.text(pdfT(txt), x, y, o);
  const font = (size, style = 'normal', col = ink) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...col); };
  const wrap = (txt, w) => doc.splitTextToSize(pdfT(txt), w);
  let y = M;

  // cabeçalho: logótipo à esquerda, empresa à direita
  y = pdfHeader(doc, s, y, M, W, grey);

  // título e dados do orçamento
  font(24, 'bold', acc); T('Orçamento', M, y);
  font(11, 'bold'); T(q.number, M, y + 7);
  const meta = [['Data', longDate(q.date)], ['Válido até', longDate(addDaysStr(q.date, q.validity))], ['Prazo de entrega', +q.deliveryDays ? `${q.deliveryDays} dias úteis após aceitação` : 'A combinar']];
  meta.forEach(([k, v], i) => { font(8, 'normal', grey); T(k, 118, y - 6 + i * 6.5); font(9.5, 'bold'); T(v, W - M, y - 6 + i * 6.5, {align:'right'}); });
  y += 16;

  // cliente
  const cname = clientName(q) || (cl && cl.name) || '';
  if (cname){
    const lines = [cl && cl.nif ? 'NIF ' + cl.nif : '', ...String(cl && cl.address || '').split('\n'), [cl && cl.email, cl && cl.phone].filter(Boolean).join('  ·  ')].map(x => (x || '').trim()).filter(Boolean);
    const bh = 15.5 + lines.length * 4.3;
    doc.setFillColor(...acc.map(v => Math.round(v * 0.08 + 255 * 0.92))); doc.roundedRect(M, y, CW, bh, 2, 2, 'F');
    font(7.5, 'bold', acc); T('CLIENTE', M + 5, y + 6);
    font(11, 'bold'); T(cname, M + 5, y + 11.5);
    font(8.5, 'normal', grey); lines.forEach((l, i) => T(l, M + 5, y + 16.5 + i * 4.3));
    y += bh + 8;
  }

  // tabela de peças
  const thumbs = (q.items || []).some(it => it.thumb);
  const cols = [];
  if (thumbs) cols.push({k:'img', w:17});
  cols.push({k:'desc', label:'Descrição', w:0}, {k:'qty', label:'Qtd.', w:14, a:'right'}, {k:'unit', label:'Preço unit.', w:26, a:'right'}, {k:'disc', label:'Desconto', w:19, a:'right'}, {k:'total', label:'Total', w:27, a:'right'});
  const fixed = cols.reduce((a, x) => a + x.w, 0); cols.find(x => x.k === 'desc').w = CW - fixed;
  let cx = M; cols.forEach(x => { x.x = cx; cx += x.w; });
  const header = () => {
    doc.setFillColor(...acc); doc.rect(M, y, CW, 8, 'F'); font(8, 'bold', [255, 255, 255]);
    cols.forEach(x => { if (x.label) T(x.label, x.a === 'right' ? x.x + x.w - 2.5 : x.x + 2.5, y + 5.3, x.a === 'right' ? {align:'right'} : undefined); });
    y += 8;
  };
  const rows = (q.items || []).map((it, i) => {
    const l = c.lines[i] || {};
    const sub = [it.ref ? 'Ref. ' + it.ref : '', (() => { const ms = [...new Set(filsOf(it).map(f => clientMat(f.mat)).filter(Boolean))]; return ms.length ? (ms.length > 1 ? 'Materiais: ' : 'Material: ') + ms.join(', ') : ''; })()].filter(Boolean).join('  ·  ');
    return {thumb:it.thumb, title:vdesc(it), sub, qty:String(it.qty), unit:eur(l.unitPrice), disc:l.disc ? `${num(it.disc, it.disc % 1 ? 1 : 0)}%` : '—', discSub:l.disc ? '-' + eur(l.disc) : '', total:eur(l.net)};
  });
  quoteExtras(c).forEach(x => rows.push({title:x.desc, sub:x.sub, qty:'', unit:'', disc:'', total:eur(x.net)}));
  header();
  const dw = cols.find(x => x.k === 'desc');
  rows.forEach((r, i) => {
    font(9.5, 'bold'); const tl = wrap(r.title, dw.w - 5);
    font(8, 'normal'); const sl = r.sub ? wrap(r.sub, dw.w - 5) : [];
    const textH = tl.length * 4.4 + sl.length * 3.8;
    const rh = Math.max(thumbs && r.thumb ? 17 : 0, textH + 6, 10);
    if (y + rh > BOTTOM){ doc.addPage(); y = M; header(); }
    if (i % 2 === 1){ doc.setFillColor(248, 249, 249); doc.rect(M, y, CW, rh, 'F'); }
    if (thumbs && r.thumb){ try{ const p = doc.getImageProperties(r.thumb); const rr = p.width / p.height; let w = 14, h = 14; if (rr > 1) h = 14 / rr; else w = 14 * rr; doc.addImage(r.thumb, p.fileType || 'PNG', M + 1.5 + (14 - w) / 2, y + (rh - h) / 2, w, h); }catch(e){} }
    let ty = y + (rh - textH) / 2 + 3.3;
    font(9.5, 'bold'); tl.forEach(t => { doc.text(t, dw.x + 2.5, ty); ty += 4.4; });
    font(8, 'normal', grey); sl.forEach(t => { doc.text(t, dw.x + 2.5, ty - 0.4); ty += 3.8; });
    const mid = y + rh / 2 + 1.3;
    const right = (k, v, style = 'normal', col = ink, dy = 0) => { const cc = cols.find(x => x.k === k); font(9, style, col); T(v, cc.x + cc.w - 2.5, mid + dy, {align:'right'}); };
    right('qty', r.qty); right('unit', r.unit);
    if (r.discSub){ right('disc', r.disc, 'normal', ink, -1.8); font(7.5, 'normal', grey); const cc = cols.find(x => x.k === 'disc'); T(r.discSub, cc.x + cc.w - 2.5, mid + 2.2, {align:'right'}); } else right('disc', r.disc, 'normal', grey);
    right('total', r.total, 'bold');
    y += rh; doc.setDrawColor(...light); doc.setLineWidth(0.2); doc.line(M, y, W - M, y);
  });
  y += 7;

  // totais (direita) e observações (esquerda)
  const QT = quoteTotals(c, q), tot = QT.rows;
  const tH = tot.length * 6 + 14;
  font(9); const notes = q.notes ? wrap(q.notes, 92) : [];
  if (y + Math.max(tH, notes.length * 4 + 8) > BOTTOM){ doc.addPage(); y = M; }
  const tx = W - M - 78;
  tot.forEach(([k, v], i) => { font(9, 'normal', grey); T(k, tx, y + 4 + i * 6); font(9.5, k === 'Descontos' ? 'normal' : 'normal'); T(v, W - M, y + 4 + i * 6, {align:'right'}); });
  const by = y + tot.length * 6 + 1.5;
  doc.setFillColor(...acc); doc.roundedRect(tx - 3, by, 81, 11, 1.5, 1.5, 'F');
  font(10, 'bold', [255, 255, 255]); T(QT.label, tx, by + 7.2); font(13, 'bold', [255, 255, 255]); T(eur(c.total), W - M - 2, by + 7.4, {align:'right'});
  if (notes.length){ font(7.5, 'bold', acc); T('OBSERVAÇÕES', M, y + 4); font(9, 'normal'); notes.forEach((t, i) => doc.text(t, M, y + 9.5 + i * 4.2)); }
  y = Math.max(by + 11, y + 9.5 + notes.length * 4.2) + 8;

  // brinde para empresa: logótipo do cliente, personalização e preços por quantidade
  if (q.corp && q.corp.on){
    const tt = tierTable(q), txt = q.corp.text ? wrap(q.corp.text, CW - 30) : [];
    const need = 12 + Math.max(txt.length * 4.2, q.corp.logo ? 20 : 0) + (tt.length ? 10 + tt.length * 6 : 0);
    if (y + need > BOTTOM){ doc.addPage(); y = M; }
    font(7.5, 'bold', acc); T('PERSONALIZAÇÃO', M, y); y += 4;
    let lw = 0; if (q.corp.logo){ try{ const pp = doc.getImageProperties(q.corp.logo), r = pp.width / pp.height; let h = 18, w = h * r; if (w > 40){ w = 40; h = w / r; } doc.addImage(q.corp.logo, pp.fileType || 'JPEG', M, y, w, h); lw = w + 5; y += 0; txt.forEach((l, i) => { font(9); doc.text(l, M + lw, y + 5 + i * 4.2); }); y += Math.max(h, txt.length * 4.2 + 2) + 4; }catch(e){ lw = 0; } }
    if (!lw && txt.length){ font(9); txt.forEach((l, i) => doc.text(l, M, y + 4 + i * 4.2)); y += txt.length * 4.2 + 6; }
    if (tt.length){
      font(7.5, 'bold', acc); T('PREÇOS POR QUANTIDADE (COM IVA)', M, y); y += 3;
      const cx = [M, M + 45, M + 90, M + 130];
      doc.setFillColor(...light); doc.rect(M, y, 160, 6.5, 'F'); font(8, 'bold', grey); T('Quantidade', cx[0] + 2, y + 4.5); T('Desconto', cx[1] + 2, y + 4.5); T('Preço por unidade', cx[2] + 2, y + 4.5); T('Total', cx[3] + 28, y + 4.5, {align:'right'}); y += 6.5;
      tt.forEach(r => { font(9.5, 'normal'); T(`${r.qty} un.`, cx[0] + 2, y + 4.6); T(r.disc ? `${num(r.disc)}%` : '—', cx[1] + 2, y + 4.6); font(9.5, 'bold'); T(eur(r.unit), cx[2] + 2, y + 4.6); T(eur(r.total), cx[3] + 28, y + 4.6, {align:'right'}); doc.setDrawColor(...light); doc.setLineWidth(.2); doc.line(M, y + 6.5, M + 160, y + 6.5); y += 6.5; });
      y += 6;
    }
  }
  // condições, pagamento e aceitação
  const ps = paySplit(q, c.total);
  const payLine = ps.pAdj >= 100 ? `Pagamento total na adjudicação: ${eur(ps.adj)}` : ps.pAdj <= 0 ? `Pagamento total na entrega: ${eur(ps.ent)}`
    : `Na adjudicação (${pctTxt(ps.pAdj)}): ${eur(ps.adj)}      Na entrega (${pctTxt(ps.pEnt)}): ${eur(ps.ent)}`;
  if (y + 12 > BOTTOM){ doc.addPage(); y = M; }
  font(7.5, 'bold', acc); T('PAGAMENTO', M, y); font(9.5, 'bold'); T(payLine, M, y + 5.5); y += 5.5 + 8;
  const cond = [condText(), s.cIban ? `Pagamento por transferência bancária para o IBAN ${s.cIban}.` : ''].filter(Boolean).join('\n');
  if (cond){
    font(8.5); const cl2 = wrap(cond, CW);
    if (y + cl2.length * 4 + 10 > BOTTOM){ doc.addPage(); y = M; }
    font(7.5, 'bold', acc); T('CONDIÇÕES', M, y); font(8.5, 'normal', grey); cl2.forEach((t, i) => doc.text(t, M, y + 5 + i * 4)); y += 5 + cl2.length * 4 + 5;
  }
  if (y + 16 > H - 16){ doc.addPage(); y = M; }
  font(8.5, 'normal', grey); T('Aceito o presente orçamento nas condições indicadas.', M, y);
  doc.setDrawColor(...grey); doc.setLineWidth(0.2); doc.line(M, y + 11, M + 85, y + 11); doc.line(W - M - 50, y + 11, W - M, y + 11);
  font(7.5, 'normal', grey); T('Assinatura do cliente', M, y + 15); T('Data', W - M - 50, y + 15);

  // rodapé em todas as páginas
  pdfFooter(doc, s, q.number, M, W, H, grey, light);
  doc.setProperties({title:pdfT(`Orçamento ${q.number}`), subject:pdfT(cname), creator:pdfT(s.company)});
  return doc;
}
/* ---------- aceitação online do orçamento ---------- */
function shareToken(){ const a = new Uint8Array(18); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
const shareUrl = q => location.origin + location.pathname + '#orcamento=' + q.share.token;
// cópia do orçamento que o cliente vê (sem custos nem margens)
function quoteSnap(q){
  const s = settings(), c = calcQuote(q), ps = paySplit(q, c.total), cl = S.clients.find(x => x.id === q.clientId);
  const lines = (q.items || []).map((it, i) => { const l = c.lines[i] || {}; const ms = [...new Set(filsOf(it).map(f => clientMat(f.mat)).filter(Boolean))];
    return {desc:vdesc(it), ref:it.ref || '', mats:ms.join(', '), qty:+it.qty || 1, unit:r2(l.unitPrice || 0), disc:+it.disc || 0, net:r2(l.net || 0)}; });
  quoteExtras(c).forEach(x => lines.push({desc:x.desc, ref:'', mats:'', qty:1, unit:r2(x.net), disc:0, net:r2(x.net)}));
  const QT = quoteTotals(c, q);
  return {number:q.number, date:q.date, validUntil:addDaysStr(q.date, q.validity), deliveryDays:+q.deliveryDays || 0, client:clientName(q), clientNif:cl ? cl.nif || '' : '',
    company:{name:s.company, nif:s.cNif, address:s.cAddress, email:s.cEmail, phone:s.cPhone, web:s.cWeb, color:docColor(s), brand:isBrand(s), logo:(s.logo || '').length < 120000 ? s.logo || '' : ''},
    lines, gross:r2(c.gross), discount:r2(c.discount), net:r2(c.net), vat:q.vat || c.incl ? r2(c.vat) : null, vatPct:s.vat, incl:c.incl, tot:QT.rows, totLabel:QT.label, total:c.total, pAdj:ps.pAdj, adj:ps.adj, pEnt:ps.pEnt, ent:ps.ent,
    notes:q.notes || '', cond:condText(), iban:s.cIban || '', corp:q.corp && q.corp.on ? {text:q.corp.text || '', logo:(q.corp.logo || '').length < 150000 ? q.corp.logo || '' : '', tiers:tierTable(q)} : null};
}
// lembretes de orçamentos sem resposta
function quoteRemind(q){
  const s = settings(), every = Math.max(1, +s.remindDays || 5), sent = q.sentAt || q.date, last = q.remindedAt || sent;
  const days = daysBetween(sent, today()), since = daysBetween(last, today()), n = (q.reminders || []).length;
  const until = addDaysStr(q.date, q.validity), expired = until < today();
  const due = !!sent && since >= every && !(q.snoozeUntil && q.snoozeUntil > today());
  return {due, days, n, until, expired, text:`Enviado há ${days} dia${days === 1 ? '' : 's'}${n ? ` · ${n} lembrete${n === 1 ? '' : 's'} (último a ${fmtDate(q.remindedAt)})` : ''}${expired ? ` · validade terminou a ${fmtDate(until)}` : ` · válido até ${fmtDate(until)}`}`};
}
function remindQuoteDlg(q){
  const r = quoteRemind(q), cl = S.clients.find(c => c.id === q.clientId) || {}, first = (clientName(q) || '').split(' ')[0], c = calcQuote(q), co = isBrand() ? 'Serras3D' : settings().company;
  const link = q.share ? shareUrl(q) : '';
  const msg = `Olá${first ? ' ' + first : ''}, tudo bem? Volto a enviar o orçamento ${q.number} (${eur(c.total)}), de ${fmtDate(q.date)}.${r.expired ? ' A validade já terminou, mas posso mantê-lo se me disser nos próximos dias.' : ` É válido até ${fmtDate(r.until)}.`}${link ? ` Pode consultá-lo e aceitá-lo aqui: ${link}` : ''} Se tiver alguma dúvida ou quiser ajustar quantidades, cores ou prazo, diga-me. Obrigado! ${co}`;
  const phone = String(cl.phone || '').replace(/\D/g, ''), wa = phone ? (phone.length === 9 ? '351' + phone : phone) : '';
  openDlg(`Lembrar o cliente · ${q.number}`, `<p style="margin:0">${esc(clientName(q) || 'Sem cliente')} · ${esc(r.text)}.</p>
    ${F('rm-msg', 'Mensagem', `<textarea id="rm-msg" style="min-height:130px">${esc(msg)}</textarea>`)}
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="btn" data-act="rm-send" data-via="whatsapp" data-to="${esc(wa)}">WhatsApp${wa ? '' : ' (escolher contacto)'}</button>${cl.email ? `<button type="button" class="btn" data-act="rm-send" data-via="email" data-to="${esc(cl.email)}">Email</button>` : ''}<button type="button" class="btn" data-act="rm-send" data-via="copia">Copiar mensagem</button></div>
    <p class="muted" style="margin:0;font-size:.82rem">Ao enviar, o lembrete fica registado e o próximo aviso aparece daqui a ${Math.max(1, +settings().remindDays || 5)} dias.${q.share ? '' : ' Este orçamento ainda não tem link: pode criá-lo em "Link para o cliente".'}</p>`,
  {submit:'', extra:`<div class="actions"><button type="button" class="btn" data-act="rm-snooze" data-id="${q.id}">Adiar 3 dias</button><button type="button" class="btn danger" data-act="rm-lost" data-id="${q.id}">Marcar como recusado</button></div>`});
  remindQuoteDlg.q = q;
}
async function markReminded(q, via){
  const n = {...q, remindedAt:today(), snoozeUntil:'', reminders:[...(q.reminders || []), {at:new Date().toISOString(), via}]};
  await put('quotes', n); return n;
}
async function quoteLink(q){
  if (!(q.items || []).length){ toast('O orçamento não tem peças.'); return; }
  q = cp(q);
  if (!q.share) q.share = {token:shareToken(), at:new Date().toISOString()};
  if (!q.acceptedOnline){ q.share.snap = quoteSnap(q); q.share.orderDraft = orderDraftOf(q); }
  if (q.status === 'rascunho') q.status = 'enviado';
  if (q.status === 'enviado' && !q.sentAt) q.sentAt = today();
  await put('quotes', q);
  shareDlg(q);
}
function shareDlg(q){
  const url = shareUrl(q), msg = `Olá${clientName(q) ? ' ' + clientName(q).split(' ')[0] : ''}! Segue o orçamento ${q.number}. Pode consultá-lo e aceitá-lo aqui: ${url}`;
  openDlg(`Link do orçamento ${q.number}`, `<p style="margin:0">Envie este link ao cliente. Ele vê o orçamento (sem custos nem margens) e pode aceitá-lo online. Quando aceitar, o orçamento passa a <b>Aceite</b> e a encomenda é criada automaticamente.</p>
    ${q.acceptedOnline ? `<p class="okbox">Aceite online por <b>${esc(q.acceptedOnline.name)}</b> em ${fmtDT(q.acceptedOnline.at)}.${q.acceptedOnline.note ? `<br>Nota: ${esc(q.acceptedOnline.note)}` : ''}</p>` : ''}
    <div class="field"><label for="sh-url">Link</label><input id="sh-url" readonly value="${esc(url)}"></div>
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="btn" data-act="sh-copy">Copiar link</button><a class="btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">Enviar por WhatsApp</a>${(S.clients.find(c => c.id === q.clientId) || {}).email ? `<a class="btn" href="mailto:${esc(S.clients.find(c => c.id === q.clientId).email)}?subject=${encodeURIComponent('Orçamento ' + q.number)}&body=${encodeURIComponent(msg)}">Enviar por email</a>` : ''}<a class="btn ghost" target="_blank" rel="noopener" href="${esc(url)}">Abrir</a></div>
    <p class="muted" style="margin:0;font-size:.82rem">Se alterar o orçamento depois de enviar o link, o cliente passa a ver a versão nova. Para deixar de o partilhar, desative o link.</p>`,
  {submit:'', extra:`<div class="actions"><button type="button" class="btn danger" data-act="sh-off" data-id="${q.id}">Desativar link</button></div>`});
}
const pubEur = v => eur(v);
const pubHead = co => `<header class="pub-h">${co.brand ? `<div class="brand-lock">${serraSvg(BRAND.amber, 40)}<span><b>Serras<i>3D</i></b><small>${esc(BRAND.tag)}</small></span></div><div class="pub-co">${co.name && !/^serras\s*3d$/i.test(co.name.trim()) ? `<b>${esc(co.name)}</b>` : ''}<small>${esc([co.nif ? 'NIF ' + co.nif : '', co.phone, co.email, co.web].filter(Boolean).join(' · '))}</small></div>` : `${co.logo ? `<img src="${esc(co.logo)}" alt="">` : ''}<div><b>${esc(co.name || '')}</b><small>${esc([co.nif ? 'NIF ' + co.nif : '', co.phone, co.email, co.web].filter(Boolean).join(' · '))}</small></div>`}</header>`;
async function publicQuote(token){
  document.body.classList.add('auth-mode', 'pub-mode');
  const box = $('#auth'); box.hidden = false; $('#app').hidden = true;
  box.innerHTML = '<div class="pub"><p class="muted">A abrir o orçamento…</p></div>';
  let r;
  try{ const {data, error} = await sb.rpc('quote_public', {p_token:token}); if (error) throw error; r = data; }
  catch(e){ box.innerHTML = '<div class="pub"><h1>Sem ligação</h1><p>Não foi possível abrir o orçamento. Verifique a ligação à internet e tente de novo.</p><button class="btn" onclick="location.reload()">Tentar de novo</button></div>'; return; }
  if (!r || !r.snap){ box.innerHTML = '<div class="pub"><h1>Orçamento indisponível</h1><p>Este link já não está ativo. Contacte quem lhe enviou o orçamento.</p></div>'; return; }
  const q = r.snap, co = q.company || {}, acc = r.accepted, expired = q.validUntil && q.validUntil < today();
  document.title = `Orçamento ${q.number} · ${co.name || ''}`;
  if (co.color) box.style.setProperty('--accent', co.color);
  const payLine = q.pAdj >= 100 ? `Pagamento total na adjudicação: ${pubEur(q.adj)}` : q.pAdj <= 0 ? `Pagamento total na entrega: ${pubEur(q.ent)}` : `${pctTxt(q.pAdj)} na adjudicação (${pubEur(q.adj)}) e ${pctTxt(q.pEnt)} na entrega (${pubEur(q.ent)})`;
  const state = acc ? `<div class="okbox"><b>Orçamento aceite</b> por ${esc(acc.name)} em ${fmtDT(acc.at)}. Obrigado! Vamos entrar em contacto para combinar os próximos passos.</div>`
    : r.status === 'recusado' ? '<div class="badbox">Este orçamento já não está disponível.</div>'
    : expired ? `<div class="badbox">Este orçamento expirou a ${fmtDate(q.validUntil)}. Contacte-nos para o atualizar.</div>`
    : `<form class="pub-acc" id="pub-form" novalidate><h2>Aceitar o orçamento</h2>
        <div class="field"><label for="pa-name">O seu nome</label><input id="pa-name" autocomplete="name" required value="${esc(q.client || '')}"></div>
        <div class="field"><label for="pa-note">Observações (opcional)</label><textarea id="pa-note" placeholder="ex.: cor preferida, morada de entrega…"></textarea></div>
        <label class="check"><input type="checkbox" id="pa-ok"> Li e aceito o orçamento e as condições indicadas.</label>
        <p class="auth-msg" id="pa-msg" hidden></p>
        <button class="btn primary" type="submit">Aceitar orçamento</button></form>`;
  box.innerHTML = `<article class="pub">
    ${pubHead(co)}
    <div class="pub-t"><div><div class="eyebrow">Orçamento</div><h1>${esc(q.number)}</h1>${q.client ? `<p>Para <b>${esc(q.client)}</b></p>` : ''}</div>
      <dl class="meta"><dt>Data</dt><dd>${fmtDate(q.date)}</dd><dt>Válido até</dt><dd>${fmtDate(q.validUntil)}</dd><dt>Prazo de entrega</dt><dd>${q.deliveryDays ? q.deliveryDays + ' dias úteis após aceitação' : 'A combinar'}</dd></dl></div>
    <div class="tbl-wrap"><table><thead><tr><th>Descrição</th><th class="r">Qtd.</th><th class="r">Preço unit.</th><th class="r">Desc.</th><th class="r">Total</th></tr></thead><tbody>
      ${q.lines.map(l => `<tr><td><b>${esc(l.desc)}</b>${l.ref || l.mats ? `<br><small class="muted">${esc([l.ref ? 'Ref. ' + l.ref : '', l.mats].filter(Boolean).join(' · '))}</small>` : ''}</td><td class="r num">${l.qty}</td><td class="r num">${pubEur(l.unit)}</td><td class="r num">${l.disc ? num(l.disc, 1) + '%' : '—'}</td><td class="r num"><b>${pubEur(l.net)}</b></td></tr>`).join('')}
    </tbody></table></div>
    <div class="pub-tot">${q.tot ? q.tot.map(([k, v]) => `<div><span>${esc(k)}</span><span class="num">${esc(v)}</span></div>`).join('') : `${q.discount > .004 ? `<div><span>Subtotal</span><span class="num">${pubEur(q.gross)}</span></div><div><span>Descontos</span><span class="num">-${pubEur(q.discount)}</span></div>` : ''}<div><span>Total sem IVA</span><span class="num">${pubEur(q.net)}</span></div><div><span>IVA${q.vat != null ? ` (${num(q.vatPct)}%)` : ''}</span><span class="num">${q.vat != null ? pubEur(q.vat) : 'Não incluído'}</span></div>`}<div class="big"><span>${esc(q.totLabel || 'Total')}</span><span class="num">${pubEur(q.total)}</span></div></div>
    ${q.corp ? `<section class="pub-corp"><h3>Personalização</h3><div class="pc-row">${q.corp.logo ? `<img src="${esc(q.corp.logo)}" alt="Logótipo">` : ''}<p>${esc(q.corp.text || '')}</p></div>${(q.corp.tiers || []).length ? `<h3>Preços por quantidade</h3><table class="pub-tiers"><thead><tr><th>Quantidade</th><th>Desconto</th><th>Por unidade</th><th>Total</th></tr></thead><tbody>${q.corp.tiers.map(t => `<tr><td>${t.qty} un.</td><td>${t.disc ? num(t.disc) + '%' : '—'}</td><td class="num">${pubEur(t.unit)}</td><td class="num"><b>${pubEur(t.total)}</b></td></tr>`).join('')}</tbody></table>` : ''}</section>` : ''}
    ${q.notes ? `<section><h3>Observações</h3><p>${esc(q.notes).replace(/\n/g, '<br>')}</p></section>` : ''}
    <section><h3>Pagamento</h3><p>${esc(payLine)}${q.iban ? `<br>Transferência bancária para o IBAN <span class="mono">${esc(q.iban)}</span>.` : ''}</p>${q.cond ? `<p class="muted">${esc(q.cond).replace(/\n/g, '<br>')}</p>` : ''}</section>
    <div id="pub-state">${state}</div>
  </article>`;
  const f = $('#pub-form');
  if (f) f.addEventListener('submit', async e => {
    e.preventDefault(); const m = $('#pa-msg'); m.hidden = true;
    const name = $('#pa-name').value.trim();
    if (name.length < 2){ m.textContent = 'Indique o seu nome.'; m.hidden = false; return; }
    if (!$('#pa-ok').checked){ m.textContent = 'Confirme que aceita o orçamento e as condições.'; m.hidden = false; return; }
    const btn = f.querySelector('button'); btn.disabled = true;
    const {error} = await sb.rpc('quote_accept', {p_token:token, p_name:name, p_note:$('#pa-note').value.trim()});
    if (error){ m.textContent = 'Não foi possível aceitar: ' + error.message; m.hidden = false; btn.disabled = false; return; }
    publicQuote(token);
  });
}

/* ---------- PDF da encomenda e comprovativo de entrega ---------- */
function pdfKit(jsPDF){
  const s = settings(), doc = new jsPDF({unit:'mm', format:'a4', compress:true});
  const k = {s, doc, W:210, H:297, M:16, acc:hexRgb(docColor(s)), ink:[28, 34, 32], grey:[104, 114, 110], light:[226, 231, 229], y:16};
  k.CW = k.W - 2 * k.M; k.BOTTOM = k.H - 24;
  k.T = (txt, x, y, o) => doc.text(pdfT(txt), x, y, o);
  k.font = (size, style = 'normal', col = k.ink) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...col); };
  k.wrap = (txt, w) => doc.splitTextToSize(pdfT(txt), w);
  k.page = need => { if (k.y + need > k.BOTTOM){ doc.addPage(); k.y = k.M; return true; } return false; };
  k.head = () => { k.y = pdfHeader(doc, s, k.y, k.M, k.W, k.grey); };
  k.title = (title, number, meta) => {
    const {M, W} = k, y = k.y;
    k.font(title.length > 14 ? 18 : 22, 'bold', k.acc); k.T(title, M, y); k.font(11, 'bold'); k.T(number, M, y + 7);
    meta.forEach(([a, b], i) => { k.font(8, 'normal', k.grey); k.T(a, 118, y - 6 + i * 6.5); k.font(9.5, 'bold'); k.T(b, W - M, y - 6 + i * 6.5, {align:'right'}); });
    k.y = y + Math.max(16, meta.length * 6.5 + 4);
  };
  k.client = o => {
    const cl = S.clients.find(x => x.id === o.clientId), cname = clientName(o); if (!cname) return;
    const {M, CW} = k, y = k.y;
    const lines = [cl && cl.nif ? 'NIF ' + cl.nif : '', ...String(cl && cl.address || '').split('\n'), [cl && cl.email, cl && cl.phone].filter(Boolean).join('  ·  ')].map(x => (x || '').trim()).filter(Boolean);
    const bh = 15.5 + lines.length * 4.3;
    doc.setFillColor(...k.acc.map(v => Math.round(v * 0.08 + 255 * 0.92))); doc.roundedRect(M, y, CW, bh, 2, 2, 'F');
    k.font(7.5, 'bold', k.acc); k.T('CLIENTE', M + 5, y + 6); k.font(11, 'bold'); k.T(cname, M + 5, y + 11.5);
    k.font(8.5, 'normal', k.grey); lines.forEach((l, i) => k.T(l, M + 5, y + 16.5 + i * 4.3)); k.y = y + bh + 8;
  };
  // tabela simples: cols = [{label, w (0 = resto), a}], rows = [[{t, sub, bold}|texto]]
  k.table = (cols, rows) => {
    const {M, CW, W} = k; const fixed = cols.reduce((a, c) => a + (c.w || 0), 0); let cx = M;
    cols.forEach(c => { if (!c.w) c.w = CW - fixed; c.x = cx; cx += c.w; });
    const hdr = () => { doc.setFillColor(...k.acc); doc.rect(M, k.y, CW, 8, 'F'); k.font(8, 'bold', [255, 255, 255]); cols.forEach(c => k.T(c.label, c.a === 'right' ? c.x + c.w - 2.5 : c.x + 2.5, k.y + 5.3, c.a === 'right' ? {align:'right'} : undefined)); k.y += 8; };
    hdr();
    rows.forEach((r, i) => {
      const cells = r.map((v, j) => { const o = typeof v === 'object' && v ? v : {t:String(v ?? '')}; k.font(9.5, o.bold || j === 0 ? 'bold' : 'normal'); const tl = k.wrap(o.t, cols[j].w - 5); k.font(8); const sl = o.sub ? k.wrap(o.sub, cols[j].w - 5) : []; return {o, tl, sl, h:tl.length * 4.4 + sl.length * 3.8}; });
      const rh = Math.max(10, ...cells.map(c => c.h + 6));
      if (k.y + rh > k.BOTTOM){ doc.addPage(); k.y = k.M; hdr(); }
      if (i % 2 === 1){ doc.setFillColor(248, 249, 249); doc.rect(M, k.y, CW, rh, 'F'); }
      cells.forEach((c, j) => { const col = cols[j]; let ty = k.y + (rh - c.h) / 2 + 3.3; const x = col.a === 'right' ? col.x + col.w - 2.5 : col.x + 2.5, al = col.a === 'right' ? {align:'right'} : undefined;
        k.font(j === 0 ? 9.5 : 9, c.o.bold || j === 0 ? 'bold' : 'normal'); c.tl.forEach(t => { doc.text(t, x, ty, al); ty += 4.4; });
        k.font(8, 'normal', k.grey); c.sl.forEach(t => { doc.text(t, x, ty - .4, al); ty += 3.8; }); });
      k.y += rh; doc.setDrawColor(...k.light); doc.setLineWidth(0.2); doc.line(M, k.y, W - M, k.y);
    });
    k.y += 7;
  };
  k.section = (label, lines, size = 9) => { k.font(size); const wl = lines.flatMap(l => k.wrap(l, k.CW)); k.page(wl.length * 4.3 + 9); k.font(7.5, 'bold', k.acc); k.T(label, k.M, k.y); k.font(size, 'normal', k.ink); wl.forEach((t, i) => doc.text(t, k.M, k.y + 5.5 + i * 4.3)); k.y += 5.5 + wl.length * 4.3 + 5; };
  k.foot = (ref, title) => {
    const {W, H, M} = k, n = doc.getNumberOfPages();
    pdfFooter(doc, s, ref, M, W, H, k.grey, k.light);
    doc.setProperties({title:pdfT(title), creator:pdfT(s.company)});
  };
  return k;
}
function orderPdf(jsPDF, o){
  const k = pdfKit(jsPDF), q = S.quotes.find(x => x.id === o.quoteId), c = q ? calcQuote(q) : null, m = orderMoney(o);
  k.head();
  k.title('Encomenda', o.number, [['Data', longDate(o.date)], ['Prazo de entrega', longDate(o.due)], ['Orçamento', o.quoteNumber || '—']].concat(o.invoice ? [['Fatura', o.invoice]] : []));
  k.client(o);
  const rows = (o.items || []).map(it => { const i = q ? (q.items || []).findIndex(x => x.id === it.id) : -1, l = i >= 0 ? c.lines[i] : null;
    const ms = [...new Set(filsOf(it).map(f => clientMat(f.mat)).filter(Boolean))];
    return [{t:it.desc || 'Peça', sub:[it.ref ? 'Ref. ' + it.ref : '', ms.length ? (ms.length > 1 ? 'Materiais: ' : 'Material: ') + ms.join(', ') : ''].filter(Boolean).join('  ·  ')}, String(it.qty), l ? eur(l.net / Math.max(1, l.qty)) : '—', l ? {t:eur(l.net), bold:true} : '—']; });
  if (c) quoteExtras(c).forEach(x => rows.push([{t:x.desc}, '', '', {t:eur(x.net), bold:true}]));
  k.table([{label:'Descrição'}, {label:'Qtd.', w:16, a:'right'}, {label:'Preço unit.', w:28, a:'right'}, {label:'Total', w:30, a:'right'}], rows);
  // totais
  const {doc, W, M} = k, tx = W - M - 78, net = +o.net || (c ? c.net : 0), vat = r2(m.total - net);
  const rates = c ? Object.keys(c.vatBy || {}).filter(r => Math.abs(c.vatBy[r]) > .004) : [];
  const tot = [['Total sem IVA', eur(net)], ...(vat > .004 ? (rates.length > 1 ? rates.map(r => [`IVA (${num(+r)}%)`, eur(c.vatBy[r])]) : [[rates.length ? `IVA (${num(+rates[0])}%)` : 'IVA', eur(vat)]]) : [['IVA', 'Não incluído']])];
  k.page(tot.length * 6 + 16);
  tot.forEach(([a, b], i) => { k.font(9, 'normal', k.grey); k.T(a, tx, k.y + 4 + i * 6); k.font(9.5); k.T(b, W - M, k.y + 4 + i * 6, {align:'right'}); });
  const by = k.y + tot.length * 6 + 1.5;
  doc.setFillColor(...k.acc); doc.roundedRect(tx - 3, by, 81, 11, 1.5, 1.5, 'F');
  k.font(10, 'bold', [255, 255, 255]); k.T(vat > .004 ? 'Total com IVA' : 'Total', tx, by + 7.2); k.font(13, 'bold', [255, 255, 255]); k.T(eur(m.total), W - M - 2, by + 7.4, {align:'right'});
  k.y = by + 19;
  // pagamentos
  k.font(7.5, 'bold', k.acc); k.page(20); k.T('PAGAMENTOS', M, k.y); k.y += 4;
  const pays = [...(o.payments || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  if (pays.length) k.table([{label:'Data'}, {label:'Referente a', w:44}, {label:'Forma', w:36}, {label:'Valor', w:30, a:'right'}], pays.map(p => [{t:fmtDate(p.date), sub:p.note || ''}, p.kind === 'adjudicacao' ? 'Adjudicação' : p.kind === 'entrega' ? 'Entrega' : 'Pagamento', p.method || '', {t:eur(p.amount), bold:true}]));
  else { k.font(9, 'normal', k.grey); k.T('Ainda não foram registados pagamentos.', M, k.y + 4); k.y += 10; }
  k.page(20);
  [['Combinado', m.ps.pAdj >= 100 ? 'Tudo na adjudicação' : m.ps.pAdj <= 0 ? 'Tudo na entrega' : `${pctTxt(m.ps.pAdj)} na adjudicação (${eur(m.ps.adj)}) · ${pctTxt(m.ps.pEnt)} na entrega (${eur(m.ps.ent)})`], ['Recebido', eur(m.paid)], ['Em dívida', eur(m.due)]].forEach(([a, b], i) => { k.font(9, 'normal', k.grey); k.T(a, M, k.y + i * 6); k.font(9.5, i === 2 ? 'bold' : 'normal', i === 2 && m.due > .004 ? [176, 42, 42] : k.ink); k.T(b, W - M, k.y + i * 6, {align:'right'}); });
  k.y += 22;
  const cond = [k.s.cIban && m.due > .004 ? `Pagamento por transferência bancária para o IBAN ${k.s.cIban}.` : '', o.notes || ''].filter(Boolean);
  if (cond.length) k.section('NOTAS', cond);
  k.section('NOTA', ['Este documento confirma a encomenda e os pagamentos recebidos. Não é uma fatura.'], 8);
  k.foot(o.number, `Encomenda ${o.number}`);
  return k.doc;
}
function deliveryPdf(jsPDF, o){
  const k = pdfKit(jsPDF), d = o.deliveredAt || today();
  k.head();
  k.title('Comprovativo de entrega', o.number, [['Data de entrega', longDate(d)], ['Encomenda', o.number], ['Data da encomenda', longDate(o.date)]].concat(o.invoice ? [['Fatura', o.invoice]] : []));
  k.client(o);
  k.table([{label:'Descrição'}, {label:'Referência', w:36}, {label:'Quantidade', w:28, a:'right'}],
    (o.items || []).map(it => [{t:it.desc || 'Peça', sub:[...new Set(filsOf(it).map(f => clientMat(f.mat)).filter(Boolean))].join(', ')}, it.ref || '—', {t:String(it.qty), bold:true}]));
  const n = (o.items || []).reduce((a, it) => a + (+it.qty || 0), 0);
  k.font(9.5, 'bold'); k.T(`Total: ${n} ${n === 1 ? 'unidade' : 'unidades'}`, k.W - k.M, k.y - 2, {align:'right'}); k.y += 6;
  if (o.notes) k.section('NOTAS', [o.notes]);
  const {doc, M, W} = k; k.page(46);
  k.font(9.5); k.T('Declaro que recebi as peças acima indicadas, em bom estado e nas quantidades referidas.', M, k.y); k.y += 18;
  doc.setDrawColor(...k.grey); doc.setLineWidth(0.2);
  [[M, 'Assinatura do cliente'], [M + 98, 'Nome legível']].forEach(([x, l]) => { doc.line(x, k.y, x + 80, k.y); k.font(7.5, 'normal', k.grey); k.T(l, x, k.y + 4); });
  k.y += 18;
  [[M, 'Entregue por'], [M + 98, 'Data']].forEach(([x, l]) => { doc.line(x, k.y, x + 80, k.y); k.font(7.5, 'normal', k.grey); k.T(l, x, k.y + 4); });
  k.y += 14;
  k.section('NOTA', ['Documento interno de controlo de entrega. Não é fatura nem documento de transporte.'], 8);
  k.foot(o.number, `Comprovativo de entrega ${o.number}`);
  return k.doc;
}
async function exportOrderPdf(o, kind){
  toast('A gerar o PDF…');
  let jsPDF; try{ jsPDF = await ensureJsPDF(); }catch(e){ toast('Não foi possível carregar o gerador de PDF. Verifique a ligação e tente de novo.'); return; }
  let doc; try{ doc = kind === 'entrega' ? deliveryPdf(jsPDF, o) : orderPdf(jsPDF, o); }catch(e){ console.error(e); toast('Ocorreu um erro ao montar o PDF.'); return; }
  const name = `${kind === 'entrega' ? 'Comprovativo de entrega' : 'Encomenda'} ${o.number}${clientName(o) ? ' - ' + clientName(o) : ''}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
  const blob = doc.output('blob'), file = new File([blob], name, {type:'application/pdf'});
  openPdfReady(name, blob, file, canShareFile(file));
}
async function exportQuotePdf(q){
  q = {...q, items:(q.items || []).map(it => { const pp = it.partId && S.parts.find(x => x.id === it.partId); return pp ? {...it, thumb:pp.thumb || ''} : it; })};
  if (!(q.items || []).length){ toast('Adicione peças ao orçamento antes de gerar o PDF.'); return; }
  toast('A gerar o PDF…');
  let jsPDF;
  try{ jsPDF = await ensureJsPDF(); }catch(e){ toast('Não foi possível carregar o gerador de PDF. Verifique a ligação e tente de novo.'); return; }
  let doc;
  try{ doc = quotePdf(jsPDF, q); }catch(e){ console.error(e); toast('Ocorreu um erro ao montar o PDF.'); return; }
  const name = `Orcamento ${q.number}${clientName(q) ? ' - ' + clientName(q) : ''}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
  const blob = doc.output('blob'), file = new File([blob], name, {type:'application/pdf'});
  const share = canShareFile(file);
  openPdfReady(name, blob, file, share);
}
function openPdfReady(name, blob, file, share){
  const d = document.createElement('dialog'); d.className = 'mini';
  d.innerHTML = `<div class="dlg"><div class="dlg-h"><h2>PDF pronto</h2></div><div class="dlg-b"><p style="margin:0"><b>${esc(name)}</b></p><p class="muted" style="margin:0">${share ? 'Guarde no aparelho ou partilhe diretamente por email, WhatsApp, etc.' : 'Guarde o ficheiro e anexe-o ao email para o cliente.'}</p></div>
    <div class="dlg-f"><div class="actions"><button type="button" class="btn" data-x="close">Fechar</button>${share ? '<button type="button" class="btn" data-x="share">Partilhar…</button>' : ''}<button type="button" class="btn primary" data-x="save">Guardar PDF</button></div></div></div>`;
  document.body.appendChild(d); d.showModal();
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', async e => {
    const x = e.target.closest('[data-x]'); if (!x) return;
    if (x.dataset.x === 'save'){ await downloads.save({filename:name, data:blob}); toast('PDF guardado.'); d.close(); }
    else if (x.dataset.x === 'share'){ try{ await navigator.share({files:[file], title:name}); d.close(); }catch(err){ if (err && err.name !== 'AbortError') toast('Não foi possível partilhar.'); } }
    else d.close();
  });
}

/* ---------- compras e stock de materiais ---------- */
const PCAT = ['Filamento', 'Peças e manutenção', 'Consumíveis', 'Acabamentos', 'Embalagem', 'Ferragens', 'Ferramentas', 'Outros'];
const UNITS = ['un.', 'g', 'kg', 'ml', 'l', 'm', 'rolo', 'caixa'];
const PSTAT = {encomendada:['Encomendada', 'warn'], recebida:['Recebida', 'ok']};
const LKIND = {bobine:'Bobine', material:'Material', despesa:'Outra despesa'};
const lineSub = l => (+l.qty || 0) * (+l.price || 0);
const lineCat = l => l.kind === 'bobine' ? 'Filamento' : (l.category || 'Outros');
function purchaseTotals(p){
  const lines = p.lines || [], sub = lines.reduce((a, l) => a + lineSub(l), 0), ship = +p.shipping || 0;
  const share = l => sub > 0 ? lineSub(l) / sub * ship : 0;
  // custo por unidade com a parte dos portes (quando se distribui)
  const unitCost = l => (+l.qty || 0) > 0 ? (+l.price || 0) + (p.shipSplit === false ? 0 : share(l) / (+l.qty)) : (+l.price || 0);
  const byCat = {}; lines.forEach(l => { const c = lineCat(l); byCat[c] = (byCat[c] || 0) + lineSub(l) + (p.shipSplit === false ? 0 : share(l)); });
  if (p.shipSplit === false && ship) byCat['Portes'] = (byCat['Portes'] || 0) + ship;
  return {sub, ship, total:r2(sub + ship), unitCost, byCat};
}
const stockLow = x => (+x.min || 0) > 0 && (+x.qty || 0) <= (+x.min || 0);
const qtyTxt = (q, u) => `${num(q, Number.isInteger(+q) ? 0 : 2)} ${u || 'un.'}`;
const lineSummary = p => (p.lines || []).map(l => l.kind === 'bobine' ? `${l.qty}× bobine ${l.material} ${l.color || ''}`.trim() : `${num(l.qty, Number.isInteger(+l.qty) ? 0 : 2)}${l.kind === 'material' ? ' ' + (l.unit || 'un.') : '×'} ${l.kind === 'material' ? (l.name || 'material') : (l.desc || 'despesa')}`).join(', ');
const suppliers = () => [...new Set(S.purchases.map(p => (p.supplier || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'));

function vPurchases(){
  const tab = st.cTab;
  const yr = today().slice(0, 4), mo = today().slice(0, 7);
  const tot = p => purchaseTotals(p).total;
  const spentM = S.purchases.filter(p => (p.date || '').startsWith(mo)).reduce((a, p) => a + tot(p), 0);
  const spentY = S.purchases.filter(p => (p.date || '').startsWith(yr)).reduce((a, p) => a + tot(p), 0);
  const pending = S.purchases.filter(p => p.status !== 'recebida');
  const stockVal = S.stock.reduce((a, x) => a + Math.max(0, +x.qty || 0) * (+x.avgCost || 0), 0);
  const tabs = `<div class="chips"><button class="chip" data-act="filter" data-k="cTab" data-v="compras" aria-pressed="${tab === 'compras'}">Compras</button><button class="chip" data-act="filter" data-k="cTab" data-v="stock" aria-pressed="${tab === 'stock'}">Materiais em stock${S.stock.filter(stockLow).length ? ` <span class="count-in">${S.stock.filter(stockLow).length}</span>` : ''}</button></div>`;
  const head = `<div class="head"><div><div class="eyebrow">Compras e stock</div><h1>Compras</h1><p>Gasto este mês: <span class="num">${eur(spentM)}</span> · em ${yr}: <span class="num">${eur(spentY)}</span>${pending.length ? ` · ${pending.length} por receber` : ''}</p></div>
    <div class="actions">${tab === 'stock' ? '<button class="btn primary" data-act="new-stock">Novo material</button>' : `${S.purchases.length ? '<button class="btn" data-act="csv-compras">Exportar CSV</button>' : ''}<button class="btn primary" data-act="new-purchase">Nova compra</button>`}</div></div>`;
  if (tab === 'stock'){
    const list = [...S.stock].sort((a, b) => (stockLow(b) - stockLow(a)) || (a.category || '').localeCompare(b.category || '', 'pt') || (a.name || '').localeCompare(b.name || '', 'pt'));
    return head + tabs + `<p class="muted" style="margin:0">Valor em stock: <b class="num">${eur(stockVal)}</b> (ao custo médio de compra). As bobines de filamento estão em <a href="#bobines">Bobines</a>.</p>
      ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Material</th><th>Categoria</th><th class="r">Quantidade</th><th class="r">Mínimo</th><th class="r">Custo médio</th><th class="r">Valor</th><th>Local</th><th></th></tr></thead><tbody>
        ${list.map(x => `<tr class="click" data-act="edit-stock" data-id="${x.id}" tabindex="0"><td><b>${esc(x.name)}</b>${x.notes ? `<br><small class="muted">${esc(x.notes)}</small>` : ''}</td><td>${esc(x.category || '—')}</td><td class="r num">${stockLow(x) ? `<span class="pill ${(+x.qty || 0) <= 0 ? 'bad' : 'warn'}">${qtyTxt(x.qty, x.unit)}</span>` : qtyTxt(x.qty, x.unit)}</td><td class="r num">${+x.min ? qtyTxt(x.min, x.unit) : '—'}</td><td class="r num">${eur(x.avgCost)}/${esc(x.unit || 'un.')}</td><td class="r num">${eur(Math.max(0, +x.qty || 0) * (+x.avgCost || 0))}</td><td>${esc(x.location || '—')}</td>
          <td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-act="use-stock" data-id="${x.id}">Usar</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Ainda não há materiais em stock. Ao receber uma compra com linhas "Material", o stock é criado automaticamente.<button class="btn" data-act="new-stock">Adicionar material</button></div>'}`;
  }
  const f = st.pFilter;
  const list = S.purchases.filter(p => !f || (p.status || 'encomendada') === f).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.number || '').localeCompare(a.number || ''));
  const chip = (v, l) => `<button class="chip" data-act="filter" data-k="pFilter" data-v="${v}" aria-pressed="${f === v}">${l}</button>`;
  const cats = {}; S.purchases.filter(p => (p.date || '').startsWith(yr)).forEach(p => Object.entries(purchaseTotals(p).byCat).forEach(([k, v]) => cats[k] = (cats[k] || 0) + v));
  const ce = Object.entries(cats).sort((a, b) => b[1] - a[1]), mx = Math.max(1, ...ce.map(x => x[1]));
  return head + tabs + `
    ${ce.length ? `<section class="panel"><h2>Gastos por categoria em ${yr}</h2><div class="hbars">${ce.map(([k, v]) => `<div class="hb"><span>${esc(k)}</span><div class="track"><i style="width:${v / mx * 100}%"></i></div><span class="v">${eur(v)}</span></div>`).join('')}</div></section>` : ''}
    <div class="chips">${chip('', 'Todas')}${chip('encomendada', 'Por receber')}${chip('recebida', 'Recebidas')}</div>
    ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Data</th><th>Fornecedor</th><th>Artigos</th><th>Fatura</th><th class="r">Total</th><th>Estado</th></tr></thead><tbody>
      ${list.map(p => { const [l, c] = PSTAT[p.status || 'encomendada']; return `<tr class="click" data-act="edit-purchase" data-id="${p.id}" tabindex="0"><td class="num">${esc(p.number)}</td><td>${fmtDate(p.date)}</td><td>${esc(p.supplier || '—')}</td><td class="muted">${esc(lineSummary(p) || '—')}</td><td class="mono">${esc(p.invoice || '—')}</td><td class="r num"><b>${eur(purchaseTotals(p).total)}</b></td><td><span class="pill ${c}">${l}</span></td></tr>`; }).join('')}
    </tbody></table></div>` : `<div class="empty">${S.purchases.length ? 'Nenhuma compra neste filtro.' : 'Ainda não registou compras. Registe aqui as bobines e outros materiais que compra: ao marcar a compra como recebida, as bobines e o stock são criados automaticamente.'}<button class="btn" data-act="new-purchase">Registar compra</button></div>`}`;
}

/* ----- formulário da compra ----- */
function purchaseForm(p){
  const isNew = !p, s = settings();
  p = p ? cp(p) : {id:uid(), number:nextNumber(S.purchases, 'COMP'), date:today(), supplier:'', invoice:'', status:'encomendada', receivedDate:'', shipping:0, shipSplit:true, notes:'', lines:[], applied:false};
  const locked = !!p.applied;
  const mats = baseTypes();
  const catOpts = PCAT.filter(c => c !== 'Filamento').map(c => [c, c]);
  const stockOpts = [['__novo', '+ Material novo…']].concat([...S.stock].sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(x => [x.id, `${x.name} (${qtyTxt(x.qty, x.unit)})`]));
  const lineRow = l => {
    const id = l.id, k = l.kind, X = (n, lab, html, cls = '') => F(`pl-${n}-${id}`, lab, html, cls);
    const qp = X('q', 'Qtd.', inp(`pl-q-${id}`, l.qty, 'number', 'min="0" step="any"'), 'f-q') + X('p', k === 'bobine' ? 'Preço/bobine (€)' : 'Preço unit. (€)', inp(`pl-p-${id}`, l.price, 'number', 'min="0" step="0.01"'), 'f-p');
    let body = '';
    if (k === 'bobine') body = X('mat', 'Material', sel(`pl-mat-${id}`, mats.map(m => [m, m]), l.material)) + X('brand', 'Marca', inp(`pl-brand-${id}`, l.brand)) + X('color', 'Cor', inp(`pl-color-${id}`, l.color, 'text', 'placeholder="ex.: Preto mate"'))
      + X('hex', 'Amostra', inp(`pl-hex-${id}`, l.hex || '#2B2B2B', 'color', 'style="height:38px;padding:3px"'), 'f-hex') + X('w', 'Peso (g)', inp(`pl-w-${id}`, l.weight || 1000, 'number', 'min="1" step="1"'), 'f-w') + X('d', 'Ø mm', sel(`pl-d-${id}`, [['1.75', '1,75'], ['2.85', '2,85']], l.diameter || '1.75'), 'f-d') + qp;
    else if (k === 'material') body = X('stock', 'Material em stock', sel(`pl-stock-${id}`, stockOpts, l.stockId && S.stock.some(x => x.id === l.stockId) ? l.stockId : '__novo'), 'f-wide')
      + `<div class="pl-new" id="pl-new-${id}" ${l.stockId && S.stock.some(x => x.id === l.stockId) ? 'hidden' : ''}>${X('name', 'Nome', inp(`pl-name-${id}`, l.name, 'text', 'placeholder="ex.: Cola em bastão"'))}${X('cat', 'Categoria', sel(`pl-cat-${id}`, catOpts, l.category || 'Consumíveis'))}${X('unit', 'Unidade', sel(`pl-unit-${id}`, UNITS.map(u => [u, u]), l.unit || 'un.'))}</div>` + qp;
    else body = X('desc', 'Descrição', inp(`pl-desc-${id}`, l.desc, 'text', 'placeholder="ex.: Espátula, serviço, ferramenta"'), 'f-wide') + X('cat', 'Categoria', sel(`pl-cat-${id}`, catOpts, l.category || 'Outros')) + qp;
    return `<div class="pline" data-id="${id}" data-kind="${k}"><div class="pl-head"><span class="pill ${k === 'bobine' ? 'info' : k === 'material' ? 'ok' : ''}">${LKIND[k]}</span><b class="num pl-tot"></b><button type="button" class="btn ghost sm" data-act="rm-pline" aria-label="Remover linha">✕</button></div><div class="pl-body">${body}</div></div>`;
  };
  const lockedLines = () => `<div class="tbl-wrap"><table><thead><tr><th>Tipo</th><th>Artigo</th><th class="r">Qtd.</th><th class="r">Preço unit.</th><th class="r">Custo real/un.</th><th class="r">Total</th></tr></thead><tbody>
    ${(p.lines || []).map(l => { const t = purchaseTotals(p); return `<tr><td>${LKIND[l.kind]}</td><td>${l.kind === 'bobine' ? `${swatch(l.hex)} ${esc(`${l.material} ${l.color || ''} · ${l.brand || 'sem marca'} · ${num(l.weight)} g`)}` : esc(l.kind === 'material' ? l.name : l.desc)}${l.kind !== 'bobine' ? `<br><small class="muted">${esc(lineCat(l))}</small>` : ''}</td><td class="r num">${l.kind === 'material' ? qtyTxt(l.qty, l.unit) : num(l.qty, 2).replace(/,00$/, '')}</td><td class="r num">${eur(l.price)}</td><td class="r num">${eur(t.unitCost(l))}</td><td class="r num">${eur(lineSub(l))}</td></tr>`; }).join('')}
  </tbody></table></div>`;
  const readLines = () => locked ? p.lines : [...document.querySelectorAll('#p-lines .pline')].map(r => {
    const id = r.dataset.id, k = r.dataset.kind, old = (p.lines || []).find(x => x.id === id) || {};
    const base = {id, kind:k, qty:numv(`pl-q-${id}`), price:numv(`pl-p-${id}`)};
    if (k === 'bobine') return {...base, material:val(`pl-mat-${id}`), brand:val(`pl-brand-${id}`).trim(), color:val(`pl-color-${id}`).trim(), hex:val(`pl-hex-${id}`), weight:numv(`pl-w-${id}`) || 1000, diameter:val(`pl-d-${id}`), spoolIds:old.spoolIds || []};
    if (k === 'material'){ const sid = val(`pl-stock-${id}`), sx = S.stock.find(x => x.id === sid);
      return sx ? {...base, stockId:sx.id, name:sx.name, category:sx.category, unit:sx.unit} : {...base, stockId:'', name:val(`pl-name-${id}`).trim(), category:val(`pl-cat-${id}`), unit:val(`pl-unit-${id}`)}; }
    return {...base, desc:val(`pl-desc-${id}`).trim(), category:val(`pl-cat-${id}`)};
  });
  const read = () => ({...p, number:val('p-number').trim(), date:val('p-date'), supplier:val('p-supplier').trim(), invoice:val('p-invoice').trim(), shipping:numv('p-ship'), shipSplit:$('#p-split').checked, notes:val('p-notes').trim(), lines:readLines()});
  purchaseForm.lineRow = lineRow; purchaseForm.read = read;
  const [sl, sc] = PSTAT[p.status || 'encomendada'];
  openDlg(isNew ? 'Nova compra' : `Compra ${p.number}`, `<div class="q-grid"><div style="display:flex;flex-direction:column;gap:14px;min-width:0">
      <div class="row">${F('p-number', 'Número', inp('p-number', p.number))}${F('p-date', 'Data da compra', inp('p-date', p.date, 'date'))}${F('p-supplier', 'Fornecedor', inp('p-supplier', p.supplier, 'text', 'list="p-sup-list" placeholder="ex.: Amazon, 3DJake"') + `<datalist id="p-sup-list">${suppliers().map(x => `<option value="${esc(x)}">`).join('')}</datalist>`)}${F('p-invoice', 'Nº da fatura', inp('p-invoice', p.invoice, 'text', 'placeholder="opcional"'))}</div>
      <p style="margin:0">Estado: <span class="pill ${sc}">${sl}</span>${p.status === 'recebida' ? ` em ${fmtDate(p.receivedDate)}` : ''}</p>
      <h3>Artigos</h3>
      ${locked ? `<p class="ctx">Compra recebida: as bobines e o stock já foram criados. Para mudar os artigos, anule primeiro a receção.</p>${lockedLines()}` : `
      <div class="items" id="p-lines">${(p.lines || []).map(lineRow).join('')}</div>
      <div class="empty" id="p-empty" ${(p.lines || []).length ? 'hidden' : ''}>Adicione as bobines, materiais ou outras despesas desta compra.</div>
      <div class="actions"><button type="button" class="btn sm" data-act="add-pline" data-kind="bobine">+ Bobine</button><button type="button" class="btn sm" data-act="add-pline" data-kind="material">+ Material</button><button type="button" class="btn sm" data-act="add-pline" data-kind="despesa">+ Outra despesa</button></div>`}
      <div class="row">${F('p-ship', 'Portes de envio (€)', inp('p-ship', p.shipping, 'number', `min="0" step="0.01" ${locked ? 'disabled' : ''}`))}<label class="check" style="align-self:end;padding-bottom:8px"><input type="checkbox" id="p-split" ${p.shipSplit !== false ? 'checked' : ''} ${locked ? 'disabled' : ''}> Somar os portes ao custo das bobines e materiais</label></div>
      ${F('p-notes', 'Notas', `<textarea id="p-notes">${esc(p.notes)}</textarea>`)}
      <p class="muted" style="margin:0">Indique os preços como os pagou (com IVA). Ao marcar a compra como recebida, as bobines aparecem em Bobines com o custo real (incluindo a parte dos portes) e os materiais entram no stock.</p>
    </div><aside class="sum" id="p-sum"></aside></div>`,
  {wide:true, extra:`<div class="actions">${isNew ? '' : `<button type="button" class="btn danger" data-act="del" data-col="purchases" data-id="${p.id}">Eliminar</button>`}${locked ? `<button type="button" class="btn" data-act="purchase-unreceive">Anular receção</button>` : `<button type="button" class="btn" data-act="purchase-receive">Guardar e marcar como recebida</button>`}</div>`,
   input: () => {
    if (!locked) document.querySelectorAll('#p-lines .pline').forEach(r => {
      const id = r.dataset.id; r.querySelector('.pl-tot').textContent = eur(numv(`pl-q-${id}`) * numv(`pl-p-${id}`));
      const sx = document.getElementById(`pl-stock-${id}`); if (sx) $(`#pl-new-${id}`).hidden = sx.value !== '__novo';
    });
    if (!locked) $('#p-empty').hidden = !!document.querySelector('#p-lines .pline');
    const t = purchaseTotals(read()), L = (l, v, cls = '') => `<div class="l ${cls}"><span>${l}</span><span>${v}</span></div>`;
    $('#p-sum').innerHTML = `<div class="eyebrow">Total da compra</div>${Object.entries(t.byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => L(k, eur(v), 'sub')).join('')}<hr>${L('Artigos', eur(t.sub))}${L('Portes', eur(t.ship))}<hr>${L('Total', eur(t.total), 'total')}`;
   },
   handler: async () => { const n = validPurchase(read()); if (!n) return; await put('purchases', n); closeDlg(); toast('Compra guardada.'); }});
}
function validPurchase(n){
  if (!n.number){ toast('Indique o número da compra.'); return null; }
  if (!n.lines.length){ toast('Adicione pelo menos um artigo.'); return null; }
  for (const l of n.lines){
    if (!(+l.qty > 0)){ toast('Todas as linhas precisam de uma quantidade maior que zero.'); return null; }
    if (l.kind === 'bobine' && !l.color){ toast('Indique a cor de cada bobine.'); return null; }
    if (l.kind === 'bobine' && (!Number.isInteger(+l.qty) || +l.qty > 100)){ toast('A quantidade de bobines tem de ser um número inteiro (até 100 por linha).'); return null; }
    if (l.kind === 'material' && !l.name){ toast('Indique o nome de cada material novo.'); return null; }
    if (l.kind === 'despesa' && !l.desc){ toast('Descreva cada despesa.'); return null; }
  }
  return n;
}
// receber: cria as bobines e soma ao stock (uma única vez)
async function receivePurchase(p){
  p = cp(p); if (p.applied) return p;
  const t = purchaseTotals(p), when = p.receivedDate || today();
  for (const l of p.lines){
    const uc = r2(t.unitCost(l));
    if (l.kind === 'bobine'){
      l.spoolIds = [];
      for (let i = 0; i < Math.round(+l.qty); i++){
        const sp = {id:uid(), material:l.material, brand:l.brand || '', color:l.color, hex:l.hex || '#888888', diameter:l.diameter || '1.75', weight:+l.weight || 1000, remaining:+l.weight || 1000, tare:200, price:uc, bought:when, location:'', purchaseId:p.id, purchaseNumber:p.number, supplier:p.supplier || ''};
        await put('spools', sp); l.spoolIds.push(sp.id);
      }
    } else if (l.kind === 'material'){
      let x = l.stockId && S.stock.find(s => s.id === l.stockId);
      if (x){ x = cp(x); l.before = {qty:+x.qty || 0, avg:+x.avgCost || 0}; l.created = false; const q0 = Math.max(0, +x.qty || 0), q1 = q0 + (+l.qty); x.avgCost = r2(q1 > 0 ? (q0 * (+x.avgCost || 0) + (+l.qty) * uc) / q1 : uc); x.qty = r2((+x.qty || 0) + (+l.qty)); }
      else { x = {id:uid(), name:l.name, category:l.category || 'Outros', unit:l.unit || 'un.', qty:r2(+l.qty), min:0, avgCost:uc, location:'', notes:''}; l.stockId = x.id; l.created = true; l.before = null; }
      x.lastPurchase = p.number; await put('stock', x);
    }
  }
  Object.assign(p, {applied:true, status:'recebida', receivedDate:when});
  await put('purchases', p);
  return p;
}
async function unreceivePurchase(p){
  p = cp(p); if (!p.applied) return p;
  const used = [];
  for (const l of p.lines.filter(l => l.kind === 'bobine')) for (const id of l.spoolIds || []){
    const sp = S.spools.find(s => s.id === id); if (!sp) continue;
    if (S.jobs.some(j => usesOf(j).some(u => u.spoolId === id)) || spoolRemain(sp) < (+sp.weight || 0)) used.push(spoolLabel(sp));
  }
  if (used.length){ toast(`Não é possível anular: já foi gasto filamento ${used.length === 1 ? 'da bobine' : 'das bobines'} ${[...new Set(used)].join(', ')}.`); return null; }
  const t = purchaseTotals(p);
  for (const l of p.lines){
    if (l.kind === 'bobine'){ for (const id of l.spoolIds || []) if (S.spools.some(s => s.id === id)) await del('spools', id); l.spoolIds = []; }
    else if (l.kind === 'material' && l.stockId){
      const x0 = S.stock.find(s => s.id === l.stockId); if (!x0) continue;
      const x = cp(x0), uc = t.unitCost(l), q1 = r2((+x.qty || 0) - (+l.qty));
      // sem movimentos desde a receção: volta exatamente ao que estava
      if (l.created && Math.abs((+x.qty || 0) - (+l.qty)) < 1e-9){ await del('stock', x.id); l.stockId = ''; l.created = false; continue; }
      if (l.before && Math.abs((+x.qty || 0) - (l.before.qty + (+l.qty))) < 1e-9){ x.qty = l.before.qty; x.avgCost = l.before.avg; }
      else { x.avgCost = r2(q1 > 0 ? Math.max(0, ((+x.qty || 0) * (+x.avgCost || 0) - (+l.qty) * uc) / q1) : (+x.avgCost || 0)); x.qty = Math.max(0, q1); }
      l.before = null; await put('stock', x);
    }
  }
  Object.assign(p, {applied:false, status:'encomendada', receivedDate:''});
  await put('purchases', p);
  return p;
}

/* ----- stock de materiais ----- */
function stockForm(x){
  const isNew = !x; x = x ? cp(x) : {id:uid(), name:'', category:'Consumíveis', unit:'un.', qty:0, min:0, avgCost:0, location:'', notes:''};
  const hist = isNew ? [] : S.purchases.filter(p => (p.lines || []).some(l => l.kind === 'material' && l.stockId === x.id)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  openDlg(isNew ? 'Novo material' : x.name, `
    <div class="row">${F('st-name', 'Nome', inp('st-name', x.name, 'text', 'placeholder="ex.: Cola em bastão, Bico 0,4 mm, Caixa 20×15"'))}${F('st-cat', 'Categoria', sel('st-cat', PCAT.filter(c => c !== 'Filamento').map(c => [c, c]), x.category))}${F('st-unit', 'Unidade', sel('st-unit', UNITS.map(u => [u, u]), x.unit))}</div>
    <div class="row">${F('st-qty', 'Quantidade em stock', inp('st-qty', x.qty, 'number', 'step="any"'))}${F('st-min', 'Avisar quando ficar abaixo de', inp('st-min', x.min, 'number', 'min="0" step="any"'))}${F('st-cost', 'Custo médio por unidade (€)', inp('st-cost', x.avgCost, 'number', 'min="0" step="0.01"'))}${F('st-loc', 'Localização', inp('st-loc', x.location, 'text', 'placeholder="ex.: Gaveta 2"'))}</div>
    ${F('st-notes', 'Notas', `<textarea id="st-notes">${esc(x.notes)}</textarea>`)}
    ${hist.length ? `<h3>Compras deste material</h3><ul class="alerts">${hist.map(p => { const l = p.lines.find(l => l.kind === 'material' && l.stockId === x.id); return `<li><span class="pill ${PSTAT[p.status || 'encomendada'][1]}">${PSTAT[p.status || 'encomendada'][0]}</span><div class="txt">${esc(p.number)} · ${esc(p.supplier || 'sem fornecedor')}<small>${fmtDate(p.date)} · ${qtyTxt(l.qty, l.unit)} a ${eur(l.price)}</small></div></li>`; }).join('')}</ul>` : ''}`,
  {extra: isNew ? '' : `<div class="actions"><button type="button" class="btn danger" data-act="del" data-col="stock" data-id="${x.id}">Eliminar</button></div>`,
   handler: async () => {
    if (!val('st-name').trim()){ toast('Indique o nome do material.'); return; }
    Object.assign(x, {name:val('st-name').trim(), category:val('st-cat'), unit:val('st-unit'), qty:numv('st-qty'), min:numv('st-min'), avgCost:numv('st-cost'), location:val('st-loc').trim(), notes:val('st-notes').trim()});
    await put('stock', x); closeDlg(); toast(isNew ? 'Material adicionado.' : 'Material atualizado.');
  }});
}
function useStockForm(x){
  x = cp(x);
  openDlg(`Usar ${x.name}`, `<p style="margin:0">Em stock: <b class="num">${qtyTxt(x.qty, x.unit)}</b></p>
    <div class="row">${F('su-q', `Quantidade usada (${esc(x.unit || 'un.')})`, inp('su-q', 1, 'number', 'min="0" step="any"'))}</div>
    <p class="muted" id="su-out" style="margin:0"></p>`,
  {submit:'Descontar do stock', input: () => { $('#su-out').textContent = `Fica com ${qtyTxt(r2((+x.qty || 0) - numv('su-q')), x.unit)}.`; },
   handler: async () => { const q = numv('su-q'); if (!(q > 0)){ toast('Indique a quantidade usada.'); return; } x.qty = r2((+x.qty || 0) - q); await put('stock', x); closeDlg(); toast(`${x.name}: ${qtyTxt(x.qty, x.unit)} em stock.`); }});
}

/* ---------- diálogo ---------- */
let onSubmit = null, onInput = null, onGcode = null;
function openDlg(title, body, {wide = false, submit = 'Guardar', extra = '', handler, input} = {}){
  const d = $('#dlg');
  d.className = wide ? 'wide' : '';
  d.innerHTML = `<form class="dlg" id="dlg-form" novalidate><div class="dlg-h"><h2>${esc(title)}</h2><button type="button" class="btn ghost" data-act="close" aria-label="Fechar">✕</button></div>
    <div class="dlg-b">${body}</div>
    <div class="dlg-f">${extra}<div class="actions"><button type="button" class="btn" data-act="close">${submit ? 'Cancelar' : 'Fechar'}</button>${submit ? `<button type="submit" class="btn primary">${esc(submit)}</button>` : ''}</div></div></form>`;
  onSubmit = handler; onInput = input || null; onGcode = null;
  if (!d.open) d.showModal();
  if (onInput) onInput();
}
function closeDlg(){ const d = $('#dlg'); if (d.open) d.close(); onSubmit = onInput = onGcode = null; }
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3200); }
const F = (id, label, inner, cls = '') => `<div class="field ${cls}"><label for="${id}">${label}</label>${inner}</div>`;
const inp = (id, v = '', type = 'text', attrs = '') => `<input id="${id}" type="${type}" value="${esc(v)}" ${attrs}>`;
const sel = (id, opts, v) => `<select id="${id}">${opts.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
function confirmDlg(title, msg, label, fn){
  openDlg(title, `<p style="margin:0">${msg}</p>`, {submit:label, handler: async () => { await fn(); closeDlg(); }});
}

/* ---------- formulários ---------- */
function spoolForm(s){
  const isNew = !s; s = s ? cp(s) : {id:uid(), material:'PLA', color:'', hex:'#2B2B2B', brand:'', diameter:'1.75', weight:1000, remaining:1000, tare:200, price:20, bought:today(), location:''};
  const mats = baseTypes();
  openDlg(isNew ? 'Nova bobine' : `Editar bobine ${s.serial || ''}`, `
    <div class="row">${F('sp-mat', 'Material', sel('sp-mat', mats.map(m => [m, m]), s.material))}${F('sp-brand', 'Marca', inp('sp-brand', s.brand))}${F('sp-diam', 'Diâmetro (mm)', sel('sp-diam', [['1.75', '1,75'], ['2.85', '2,85']], s.diameter))}</div>
    <div class="row">${F('sp-color', 'Cor', inp('sp-color', s.color, 'text', 'placeholder="ex.: Preto mate" required'))}${F('sp-hex', 'Amostra de cor', inp('sp-hex', s.hex, 'color', 'style="height:40px;padding:4px"'))}${F('sp-loc', 'Localização', inp('sp-loc', s.location, 'text', 'placeholder="ex.: Caixa seca A"'))}</div>
    <div class="row">${F('sp-weight', 'Peso líquido (g)', inp('sp-weight', s.weight, 'number', 'min="1" step="1"'))}${F('sp-rem', 'Restante (g)', inp('sp-rem', s.remaining, 'number', 'step="1"'))}${F('sp-tare', 'Peso da bobine vazia (g)', inp('sp-tare', s.tare, 'number', 'min="0" step="1"'), '')}</div>
    <div class="row">${F('sp-lib', 'Material da biblioteca (preço nos orçamentos)', sel('sp-lib', [['', `Automático (${esc((libFind(s.material) || {name:'primeiro do mesmo tipo'}).name)})`]].concat(libMats().map(m => [m.id, `${m.name} · ${eur(m.eurKg)}/kg`])), s.matId || ''))}</div>
    <div class="row">${F('sp-price', 'Preço pago (€)', inp('sp-price', s.price, 'number', 'min="0" step="0.01"'))}${F('sp-bought', 'Data de compra', inp('sp-bought', s.bought, 'date'))}${F('sp-dried', 'Última secagem', inp('sp-dried', s.driedAt || '', 'date'))}</div>`,
  {handler: async () => {
    if (!val('sp-color').trim()){ toast('Indique a cor da bobine.'); return; }
    Object.assign(s, {matId:val('sp-lib'), material:val('sp-mat'), brand:val('sp-brand').trim(), diameter:val('sp-diam'), color:val('sp-color').trim(), hex:val('sp-hex'), location:val('sp-loc').trim(),
      weight:numv('sp-weight'), remaining:numv('sp-rem'), tare:numv('sp-tare'), price:numv('sp-price'), bought:val('sp-bought'), driedAt:val('sp-dried')});
    await put('spools', s); closeDlg(); toast(isNew ? 'Bobine adicionada.' : 'Bobine atualizada.');
  }});
}
/* ---------- impressão direta na impressora térmica (ESC/POS) ---------- */
// "documento" com a mesma interface do jsPDF usada pelas etiquetas, mas que desenha num canvas (pontos da impressora)
const IMGCACHE = new Map();
async function preloadImgs(srcs){ await Promise.all([...new Set(srcs.filter(Boolean))].filter(x => !IMGCACHE.has(x)).map(src => new Promise(res => { const i = new Image(); i.onload = () => { IMGCACHE.set(src, i); res(); }; i.onerror = () => res(); i.src = src; }))); }
const thermalCfg = () => { let c = {}; try{ c = JSON.parse(localStorage.getItem('thermal') || '{}'); }catch(e){} return {via:/Win/i.test(navigator.platform || navigator.userAgent) ? 'serial' : 'usb', dots:576, dpm:8, cut:true, baud:9600, feed:3, ...c}; };
const saveThermal = c => { try{ localStorage.setItem('thermal', JSON.stringify(c)); }catch(e){} };
function rasterDocClass(cfg){
  const dpm = cfg.dpm, wmm = cfg.dots / dpm;
  return class RasterDoc {
    constructor(o){ this.pages = []; this.W = o.format[0]; this.off = (this.W - wmm) / 2; this._page(o.format[1]); this.fs = 10; this.fam = 'normal'; this.tc = '#000'; this.dc = '#000'; this.fc = '#000'; this.lw = .2; this.dash = []; }
    _page(h){ const c = document.createElement('canvas'); c.width = cfg.dots; c.height = Math.ceil(h * dpm); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); this.pages.push(c); this.c = x; }
    addPage(f){ this._page(f[1]); }
    X(v){ return (v - this.off) * dpm; } Y(v){ return v * dpm; }
    rgb(a){ return a.length === 1 ? `rgb(${a[0]},${a[0]},${a[0]})` : `rgb(${a[0]},${a[1]},${a[2]})`; }
    setFont(f, st){ this.fam = st || 'normal'; } setFontSize(z){ this.fs = z; }
    _font(){ this.c.font = `${this.fam === 'bold' ? 'bold ' : ''}${this.fs * .3528 * dpm}px Arial, Helvetica, sans-serif`; }
    setTextColor(...a){ this.tc = this.rgb(a); } setDrawColor(...a){ this.dc = this.rgb(a); } setFillColor(...a){ this.fc = this.rgb(a); }
    setLineWidth(w){ this.lw = w; } setLineDashPattern(d){ this.dash = d || []; } setProperties(){}
    getTextWidth(t){ this._font(); return this.c.measureText(String(t)).width / dpm; }
    splitTextToSize(t, w){ const out = []; String(t).split('\n').forEach(par => { let cur = ''; par.split(' ').forEach(word => { const tr = cur ? cur + ' ' + word : word; if (this.getTextWidth(tr) <= w || !cur) cur = tr; else { out.push(cur); cur = word; } }); out.push(cur); }); return out; }
    text(t, x, y, o = {}){ this._font(); const c = this.c; c.fillStyle = this.tc; c.textBaseline = 'alphabetic'; c.textAlign = o.align === 'right' ? 'right' : o.align === 'center' ? 'center' : 'left'; (Array.isArray(t) ? t : [t]).forEach((l, i) => c.fillText(String(l), this.X(x), this.Y(y + i * this.fs * .3528 * 1.15))); }
    line(x1, y1, x2, y2){ const c = this.c; c.strokeStyle = this.dc; c.lineWidth = Math.max(1, this.lw * dpm); c.setLineDash(this.dash.map(v => v * dpm)); c.beginPath(); c.moveTo(this.X(x1), this.Y(y1)); c.lineTo(this.X(x2), this.Y(y2)); c.stroke(); c.setLineDash([]); }
    rect(x, y, w, h, st){ const c = this.c; if (st === 'F' || st === 'FD'){ c.fillStyle = this.fc; c.fillRect(this.X(x), this.Y(y), w * dpm, h * dpm); } else { c.strokeStyle = this.dc; c.lineWidth = Math.max(1, this.lw * dpm); c.strokeRect(this.X(x), this.Y(y), w * dpm, h * dpm); } }
    lines(d, x, y, sc = [1, 1], st, closed){ const c = this.c; c.beginPath(); let cx = x, cy = y; c.moveTo(this.X(cx), this.Y(cy)); d.forEach(([dx, dy]) => { cx += dx * sc[0]; cy += dy * sc[1]; c.lineTo(this.X(cx), this.Y(cy)); }); if (closed) c.closePath(); c.fillStyle = this.fc; c.fill(); }
    getImageProperties(src){ const i = IMGCACHE.get(src); if (!i) throw new Error('imagem não carregada'); return {width:i.naturalWidth, height:i.naturalHeight, fileType:'PNG'}; }
    addImage(src, t, x, y, w, h){ const i = IMGCACHE.get(src); if (i) this.c.drawImage(i, this.X(x), this.Y(y), w * dpm, h * dpm); }
  };
}
// canvas → comandos ESC/POS (imagem raster GS v 0, em faixas), com avanço e corte no fim de cada etiqueta
function escposFromCanvases(pages, cfg){
  const out = [0x1b, 0x40];
  pages.forEach(cv => {
    const w = cv.width, h = cv.height, bw = Math.ceil(w / 8), px = cv.getContext('2d').getImageData(0, 0, w, h).data;
    for (let y0 = 0; y0 < h; y0 += 128){
      const rows = Math.min(128, h - y0);
      out.push(0x1d, 0x76, 0x30, 0, bw & 255, bw >> 8, rows & 255, rows >> 8);
      for (let y = y0; y < y0 + rows; y++) for (let bx = 0; bx < bw; bx++){ let b = 0; for (let k = 0; k < 8; k++){ const x = bx * 8 + k; if (x < w){ const i = (y * w + x) * 4, lum = px[i] * .299 + px[i + 1] * .587 + px[i + 2] * .114; if (lum < 150) b |= 0x80 >> k; } } out.push(b); }
    }
    out.push(0x1b, 0x64, cfg.feed || 3);
    if (cfg.cut) out.push(0x1d, 0x56, 0x42, 0);
  });
  return new Uint8Array(out);
}
// envio: USB (WebUSB), porta série/COM (Web Serial, também Bluetooth emparelhado no Windows) ou Bluetooth BLE
const BLE_SERVICES = ['000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455'];
async function thermalSend(bytes, cfg, ask = false){
  const chunks = (n, f) => { const a = []; for (let i = 0; i < bytes.length; i += n) a.push(bytes.slice(i, i + n)); return a.reduce((p, c) => p.then(() => f(c)), Promise.resolve()); };
  if (cfg.via === 'usb'){
    if (!navigator.usb) throw new Error('Este navegador não suporta USB direto (use Chrome ou Edge).');
    let dev = !ask && (await navigator.usb.getDevices())[0];
    if (!dev) dev = await navigator.usb.requestDevice({filters:[]}).catch(async e => { if (e.name === 'NotFoundError') throw new Error('Nenhuma impressora escolhida.'); throw e; });
    await dev.open(); if (!dev.configuration) await dev.selectConfiguration(1);
    const itf = dev.configuration.interfaces.find(i => i.alternates.some(a => a.endpoints.some(e => e.direction === 'out'))) || dev.configuration.interfaces[0];
    try{ await dev.claimInterface(itf.interfaceNumber); }catch(e){ await dev.close().catch(() => {}); throw new Error('O sistema não deixou usar a impressora por USB (no Windows o controlador da impressora bloqueia o acesso). Experimente "Porta série" ou o PDF.'); }
    const ep = itf.alternates[0].endpoints.find(e => e.direction === 'out');
    await chunks(16384, c => dev.transferOut(ep.endpointNumber, c));
    await dev.releaseInterface(itf.interfaceNumber).catch(() => {}); await dev.close().catch(() => {});
  } else if (cfg.via === 'serial'){
    if (!navigator.serial) throw new Error('Este navegador não suporta porta série (use Chrome ou Edge no computador).');
    let port = !ask && (await navigator.serial.getPorts())[0];
    if (!port) port = await navigator.serial.requestPort().catch(e => { throw new Error('Nenhuma porta escolhida.'); });
    await port.open({baudRate:+cfg.baud || 9600}).catch(e => { if (!/already open/i.test(e.message)) throw e; });
    const w = port.writable.getWriter(); await chunks(4096, c => w.write(c)); await w.ready; w.releaseLock(); await port.close().catch(() => {});
  } else {
    if (!navigator.bluetooth) throw new Error('Este navegador não suporta Bluetooth (use Chrome no Android ou no computador).');
    const dev = thermalSend.ble && !ask ? thermalSend.ble : await navigator.bluetooth.requestDevice({acceptAllDevices:true, optionalServices:BLE_SERVICES});
    thermalSend.ble = dev;
    const srv = await dev.gatt.connect();
    let ch = null;
    for (const su of BLE_SERVICES){ try{ const sv = await srv.getPrimaryService(su); const cs = await sv.getCharacteristics(); ch = cs.find(c => c.properties.writeWithoutResponse || c.properties.write); if (ch) break; }catch(e){} }
    if (!ch) throw new Error('Esta impressora Bluetooth não tem um serviço de impressão conhecido.');
    await chunks(180, c => ch.properties.writeWithoutResponse ? ch.writeValueWithoutResponse(c) : ch.writeValue(c));
  }
}
async function thermalPrintLabels(orders, mode, vols, ask){
  const cfg = thermalCfg(), qr = await ensureQR();
  await preloadImgs(orders.flatMap(o => (o.items || []).map(i => i.thumb)));
  const doc = orderLabelsPdf(rasterDocClass(cfg), qr, orders, mode, vols);
  const bytes = escposFromCanvases(doc.pages, cfg);
  await thermalSend(bytes, cfg, ask);
  return doc.pages.length;
}
async function thermalTest(){
  const cfg = thermalCfg(), D = rasterDocClass(cfg), d = new D({format:[80, 34]});
  pdfSerra(d, 6, 4, 9, [0, 0, 0]); d.setFont('helvetica', 'bold'); d.setFontSize(16); d.setTextColor(0); d.text('Serras3D', 19, 11.5);
  d.setFont('helvetica', 'normal'); d.setFontSize(9); d.text(pdfT(`Teste de impressão · ${fmtDT(new Date().toISOString())}`), 6, 20); d.text(pdfT(`${cfg.dots} pontos de largura · ${cfg.via === 'usb' ? 'USB' : cfg.via === 'serial' ? 'Porta série' : 'Bluetooth'}`), 6, 25);
  d.setDrawColor(0); d.setLineWidth(.3); d.line(4, 29, 76, 29);
  await thermalSend(escposFromCanvases(d.pages, cfg), cfg, true);
}
function thermalDlg(){
  const c = thermalCfg();
  openDlg('Impressora térmica', `<p style="margin:0">Imprime as etiquetas diretamente, sem PDF, numa impressora térmica ESC/POS (a maioria das de talões e etiquetas de 80 mm). Funciona no <b>Chrome</b> ou no <b>Edge</b>. A escolha fica guardada neste aparelho.</p>
    <div class="row">${F('th-via', 'Ligação', sel('th-via', [['usb', 'USB (direto)'], ['serial', 'Porta série / COM (USB-série ou Bluetooth emparelhado)'], ['ble', 'Bluetooth (impressoras portáteis)']], c.via))}${F('th-dots', 'Largura do papel', sel('th-dots', [['576', '80 mm (576 pontos)'], ['512', '80 mm (512 pontos)'], ['384', '58 mm (384 pontos)']], String(c.dots)))}</div>
    <div class="row">${F('th-baud', 'Velocidade (só porta série)', sel('th-baud', ['9600', '19200', '38400', '115200'].map(v => [v, v]), String(c.baud)))}${F('th-feed', 'Avanço no fim (linhas)', inp('th-feed', c.feed, 'number', 'min="0" max="20"'))}<label class="check" style="align-self:end"><input type="checkbox" id="th-cut" ${c.cut ? 'checked' : ''}> Cortar o papel</label></div>
    <div class="hint" style="line-height:1.5"><b>Qual escolher?</b><br>
      · <b>Windows:</b> o USB direto quase nunca funciona, porque o controlador da impressora fica com ela. Use <b>Porta série</b> se a impressora aparecer como porta COM (muitas USB-série e as Bluetooth emparelhadas aparecem). Se não aparecer, continue a usar o PDF.<br>
      · <b>Mac, Linux e Android (Chrome):</b> USB direto costuma funcionar; no Android liga-se com um cabo OTG.<br>
      · <b>Bluetooth:</b> para impressoras portáteis BLE; no Android e no computador com Chrome. iPhone/iPad não permitem.</div>`,
  {submit:'Guardar', extra:'<div class="actions"><button type="button" class="btn" data-act="th-test">Guardar e imprimir teste</button></div>', handler: () => { saveThermal(readTh()); closeDlg(); toast('Impressora térmica guardada neste aparelho.'); }});
  function readTh(){ return {via:val('th-via'), dots:+val('th-dots'), baud:+val('th-baud'), feed:Math.max(0, Math.round(numv('th-feed'))), cut:$('#th-cut').checked, dpm:8}; }
  thermalDlg.read = readTh;
}
/* ---------- etiquetas das encomendas em papel térmico de 80 mm (identificar as peças prontas) ---------- */
const orderUrl = o => location.origin + location.pathname + '#encomenda=' + encodeURIComponent(o.id);
function orderLabelsDlg(only){
  const list = S.orders.map(o => ({o, s:orderState(o)})).filter(({o, s}) => only ? o.id === only : s.status !== 'cancelada' && s.status !== 'entregue')
    .sort((a, b) => (a.o.due || '9').localeCompare(b.o.due || '9'));
  if (!list.length){ toast('Não há encomendas por entregar.'); return; }
  openDlg(only ? `Etiquetas da encomenda ${list[0].o.number}` : 'Etiquetas das encomendas', `<p style="margin:0">Etiquetas para impressora térmica de <b>80 mm</b> (uma etiqueta por corte, com a altura que o conteúdo precisar), para colar na caixa ou no saco das peças prontas. O código QR abre a encomenda na aplicação. Ao imprimir, escolha a impressora térmica e o tamanho real (100%).</p>
    <div class="row">${F('ol-mode', 'Tipo de etiqueta', sel('ol-mode', [['enc', 'Uma por encomenda, com a lista de peças'], ['peca', 'Uma por peça (cada linha da encomenda)']], 'enc'))}<div class="field" id="ol-vol-w"><label for="ol-vol">Volumes por encomenda</label>${inp('ol-vol', 1, 'number', 'min="1" max="20" step="1"')}<span class="hint">Imprime "Volume 1 de 2", "2 de 2"…</span></div></div>
    ${only ? `<input type="checkbox" data-ol="${only}" checked hidden>` : `<div class="lb-list">${list.map(({o, s}) => `<label class="check"><input type="checkbox" data-ol="${o.id}" ${s.status === 'pronta' ? 'checked' : ''}> <b class="mono">${esc(o.number)}</b> ${esc(clientName(o) || 'Sem cliente')} <span class="pill ${OSTATUS[s.status][1]}">${OSTATUS[s.status][0]}</span></label>`).join('')}</div>`}
    <p class="muted" id="ol-out" style="margin:0"></p>`,
  {wide:!only, submit:'Gerar PDF', extra:`<div class="actions"><button type="button" class="btn" data-act="th-setup">Configurar impressora…</button><button type="button" class="btn" data-act="ol-thermal">Imprimir na térmica</button></div>`, input: () => {
    $('#ol-vol-w').hidden = val('ol-mode') !== 'enc';
    const os = [...document.querySelectorAll('[data-ol]:checked')].map(i => S.orders.find(o => o.id === i.dataset.ol)).filter(Boolean);
    const n = val('ol-mode') === 'enc' ? os.length * Math.max(1, Math.round(numv('ol-vol'))) : os.reduce((a, o) => a + (o.items || []).length, 0);
    $('#ol-out').textContent = `${n} etiqueta${n === 1 ? '' : 's'} (papel térmico 80 mm)`;
  }, handler: async () => {
    const os = [...document.querySelectorAll('[data-ol]:checked')].map(i => S.orders.find(o => o.id === i.dataset.ol)).filter(Boolean);
    if (!os.length){ toast('Escolha pelo menos uma encomenda.'); return; }
    let jsPDF, qr; try{ jsPDF = await ensureJsPDF(); qr = await ensureQR(); }catch(e){ toast('Não foi possível carregar o gerador de PDF. Verifique a ligação.'); return; }
    let doc; try{ doc = orderLabelsPdf(jsPDF, qr, os, val('ol-mode'), Math.min(20, Math.max(1, Math.round(numv('ol-vol'))))); }catch(e){ console.error(e); toast('Ocorreu um erro ao montar o PDF.'); return; }
    await downloads.save({filename:(os.length === 1 ? `etiquetas-${os[0].number}` : `etiquetas-encomendas-${today()}`) + '.pdf', data:doc.output('blob')}); closeDlg(); toast('PDF das etiquetas criado.');
  }});
}
// papel térmico de 80 mm: área impressa ~72 mm; só preto (sem fundos de cor); cada etiqueta é uma página com a altura do conteúdo
function orderLabelsPdf(jsPDF, qrcode, orders, mode, vols){
  const s = settings(), W = 80, M = 4, CW = W - 2 * M, K = [0, 0, 0];
  const labels = [];
  orders.forEach(o => {
    const items = o.items || [];
    if (mode === 'peca') items.forEach((it, i) => labels.push({o, it, sub:`Peça ${i + 1} de ${items.length}`}));
    else for (let v = 1; v <= vols; v++) labels.push({o, vol:vols > 1 ? `Volume ${v} de ${vols}` : ''});
  });
  // desenha uma etiqueta; com dry=true só mede a altura
  const draw = (doc, L, dry) => {
    const {o} = L;
    const font = (z, st = 'normal') => { doc.setFont('helvetica', st); doc.setFontSize(z); doc.setTextColor(...K); };
    const T = (t, x, y, opt) => { if (!dry) doc.text(t, x, y, opt); };
    const wrap = (t, w, z, st = 'normal') => { font(z, st); return doc.splitTextToSize(pdfT(t), w); };
    const line = (y, dash) => { if (dry) return; doc.setDrawColor(...K); doc.setLineWidth(dash ? .2 : .4); if (dash) doc.setLineDashPattern([1, 1], 0); doc.line(M, y, W - M, y); if (dash) doc.setLineDashPattern([], 0); };
    const fit = (t, w, z) => { font(z, 'bold'); while (z > 10 && doc.getTextWidth(pdfT(t)) > w){ z -= 1; doc.setFontSize(z); } return z; };
    let y = M + 3;
    if (isBrand(s)){ if (!dry) pdfSerra(doc, M, y - 3.6, 4.4, K); font(9.5, 'bold'); T('Serras3D', M + 6.6, y); }
    else { font(8.5, 'bold'); T(pdfT(s.company || ''), M, y); }
    font(7.5); T(pdfT(fmtDate(today())), W - M, y, {align:'right'}); y += 2.5; line(y); y += 4;
    const qs = 22, tw = CW - qs - 2;
    if (!dry) drawQR(doc, qrcode, orderUrl(o), W - M - qs, y - 1.5, qs);
    font(7, 'bold'); T('ENCOMENDA', M, y + 1); const zn = fit(o.number, tw, 22); T(pdfT(o.number), M, y + 9); y += 15;
    font(7, 'bold'); T('CLIENTE', M, y); y += 4.6;
    const cl = wrap(clientName(o) || '—', tw, 13, 'bold').slice(0, 2); cl.forEach(l => { T(l, M, y); y += 5.2; });
    y = Math.max(y, M + 3 + 6.5 + qs + 1);
    const tot = (o.items || []).reduce((a, i) => a + (+i.qty || 0), 0);
    font(7, 'bold'); T('ENTREGAR ATÉ', M, y + 1); T('UNIDADES', W - M, y + 1, {align:'right'}); y += 5.6;
    font(12, 'bold'); T(pdfT(o.due ? fmtDate(o.due) : 'A combinar'), M, y); T(String(tot), W - M, y, {align:'right'}); y += 3;
    if (L.vol || L.sub){
      y += 2; if (!dry){ doc.setFillColor(...K); doc.rect(M, y, CW, 8, 'F'); }
      font(12, 'bold'); if (!dry) doc.setTextColor(255, 255, 255); T(pdfT((L.vol || L.sub).toUpperCase()), W / 2, y + 5.6, {align:'center'}); y += 8;
    }
    y += 3; line(y); y += 5;
    if (L.it){
      const it = L.it;
      font(7, 'bold'); T(isArt(it) ? 'ARTIGO' : 'PEÇA', M, y); y += 6;
      wrap(it.desc || 'Peça', CW, 16, 'bold').slice(0, 3).forEach(l => { T(l, M, y); y += 6.4; });
      const ms = isArt(it) ? compsText(it) : [...new Set(filsOf(it).map(f => clientMat(f.mat)).filter(Boolean))].join(', ');
      const sub = [it.ref ? 'Ref. ' + it.ref : '', ms].filter(Boolean).join(' · ');
      if (sub){ wrap(sub, CW, 8.5).slice(0, 4).forEach(l => { T(l, M, y); y += 3.8; }); }
      if (it.thumb){ y += 1.5; const box = 38; if (!dry){ try{ const pr = doc.getImageProperties(it.thumb), r = Math.min(box / pr.width, box / pr.height); doc.addImage(it.thumb, pr.fileType || 'PNG', M + (CW - pr.width * r) / 2, y, pr.width * r, pr.height * r); }catch(e){} } y += box + 2; }
      y += 2; font(7, 'bold'); T('QUANTIDADE', M, y); y += 9;
      font(24, 'bold'); T(`${it.qty} ${+it.qty === 1 ? 'unidade' : 'unidades'}`, M, y); y += 4;
    } else {
      font(7, 'bold'); T('PEÇAS', M, y); y += 5;
      (o.items || []).forEach(it => {
        const dl = wrap(it.desc || 'Peça', CW - 21, 10, 'bold').slice(0, 2);
        const sub = [it.ref ? 'Ref. ' + it.ref : '', isArt(it) ? compsText(it) : ''].filter(Boolean).join(' · ');
        const sl = sub ? wrap(sub, CW - 21, 7.5).slice(0, 3) : [];
        const top = y;
        if (!dry){ doc.setDrawColor(...K); doc.setLineWidth(.35); doc.rect(M, top - 3.2, 4, 4); }
        font(10, 'bold'); dl.forEach((l, k) => T(l, M + 6, top + k * 4.3));
        let yy = top + dl.length * 4.3 - .6; font(7.5); sl.forEach(l => { T(l, M + 6, yy); yy += 3.3; });
        font(14, 'bold'); T(`× ${it.qty}`, W - M, top + .6, {align:'right'});
        y = Math.max(yy, top + 4.3) + 2.2;
        if (!dry){ doc.setDrawColor(...K); doc.setLineWidth(.15); doc.setLineDashPattern([.6, .8], 0); doc.line(M, y - 2.6, W - M, y - 2.6); doc.setLineDashPattern([], 0); }
        y += 1.4;
      });
      font(10, 'bold'); T(`Total: ${tot} ${tot === 1 ? 'unidade' : 'unidades'}`, W - M, y + 1, {align:'right'}); y += 4;
      if (o.notes){ y += 2; font(7, 'bold'); T('NOTAS', M, y); y += 4; wrap(o.notes, CW, 8.5).slice(0, 8).forEach(l => { T(l, M, y); y += 3.8; }); }
    }
    y += 3; line(y, true); y += 4;
    font(7); T(pdfT(`${o.number}${clientName(o) ? ' · ' + clientName(o) : ''}`), W / 2, y, {align:'center'}); y += 4;
    return y + 2;
  };
  const meas = new jsPDF({unit:'mm', format:[W, 300], compress:true});
  let doc = null;
  labels.forEach(L => {
    const h = Math.max(W + 1, Math.ceil(draw(meas, L, true)));
    if (!doc) doc = new jsPDF({unit:'mm', format:[W, h], orientation:'portrait', compress:true});
    else doc.addPage([W, h], 'portrait');
    draw(doc, L, false);
  });
  doc.setProperties({title:pdfT('Etiquetas de encomendas'), creator:pdfT(s.company)});
  return doc;
}
/* ---------- leitor de códigos (câmara do telemóvel) ---------- */
const SCAN_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M7 9v6M10 9v6M13 9v6M16 9v6"/></svg>';
function spoolFromCode(txt){
  const t = String(txt || '').trim(), m = /#bobine=([^&\s]+)/.exec(t);
  if (m) return S.spools.find(x => x.id === decodeURIComponent(m[1])) || null;
  const u = t.toUpperCase().replace(/\s+/g, ''), n = /^B?0*(\d+)$/.exec(u);
  return S.spools.find(x => (x.serial || '').toUpperCase() === u) || (n && S.spools.find(x => serialNum(x.serial) === +n[1])) || null;
}
// abre a câmara traseira e devolve o texto do primeiro código lido (código de barras ou QR); também aceita escrever o número
function scanCode(title){
  return new Promise(resolve => {
    let d = document.getElementById('scan-dlg');
    if (!d){ d = document.createElement('dialog'); d.id = 'scan-dlg'; d.className = 'scan-dlg'; document.body.append(d); }
    d.innerHTML = `<div class="scan-h"><b>${esc(title)}</b><button type="button" class="btn ghost" data-x aria-label="Fechar">✕</button></div>
      <div class="scan-v"><video playsinline muted></video><i class="scan-line"></i></div>
      <p class="muted" id="scan-msg">A abrir a câmara…</p>
      <form class="scan-man"><input id="scan-in" placeholder="Ou escreva o número (ex.: B0007)" autocomplete="off" autocapitalize="characters" aria-label="Número da bobine"><button class="btn">OK</button></form>`;
    let stream = null, timer = null, done = false, busy = false;
    const msg = t => { const e = d.querySelector('#scan-msg'); if (e) e.textContent = t; };
    const finish = v => { if (done) return; done = true; clearInterval(timer); if (stream) stream.getTracks().forEach(t => t.stop()); if (d.open) d.close(); resolve(v); };
    d.querySelector('[data-x]').onclick = () => finish(null);
    d.oncancel = e => { e.preventDefault(); finish(null); };
    d.querySelector('.scan-man').onsubmit = e => { e.preventDefault(); const v = d.querySelector('#scan-in').value.trim(); if (v) finish(v); };
    d.showModal();
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      d.querySelector('.scan-v').hidden = true; msg('Este navegador não lê códigos com a câmara (use o Chrome no Android). Escreva o número da etiqueta.'); d.querySelector('#scan-in').focus(); return;
    }
    (async () => {
      try{
        const sup = await BarcodeDetector.getSupportedFormats().catch(() => []), formats = ['code_128', 'qr_code'].filter(f => !sup.length || sup.includes(f));
        const det = new BarcodeDetector({formats});
        stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}, width:{ideal:1280}}, audio:false});
        if (done){ stream.getTracks().forEach(t => t.stop()); return; }
        const v = d.querySelector('video'); v.srcObject = stream; await v.play();
        msg('Aponte a câmara para o código de barras da etiqueta.');
        timer = setInterval(async () => {
          if (busy || done || v.readyState < 2) return; busy = true;
          try{ const r = await det.detect(v); if (r.length && r[0].rawValue){ if (navigator.vibrate) navigator.vibrate(60); finish(r[0].rawValue); } }catch(e){}
          busy = false;
        }, 200);
      }catch(e){ d.querySelector('.scan-v').hidden = true; msg('Não foi possível usar a câmara (autorize o acesso à câmara no navegador). Pode escrever o número da etiqueta.'); }
    })();
  });
}
async function ensureBarcode(){
  if (window.JsBarcode) return window.JsBarcode;
  await loadScript('vendor/jsbarcode-code128.js'); if (!window.JsBarcode) throw new Error('barcode'); return window.JsBarcode;
}
// Code 128 com zona de silêncio de 10 módulos de cada lado
function drawBarcode(doc, text, x, y, w, h){
  const o = {}; window.JsBarcode(o, text, {format:'CODE128'});
  const bits = o.encodings.map(e => e.data).join(''), m = w / (bits.length + 20);
  doc.setFillColor(0, 0, 0);
  let i = 0; while (i < bits.length){ if (bits[i] !== '1'){ i++; continue; } let e = i; while (e < bits.length && bits[e] === '1') e++; doc.rect(x + (10 + i) * m, y, (e - i) * m, h, 'F'); i = e; }
}
/* ---------- etiquetas das bobines ---------- */
const spoolUrl = s => location.origin + location.pathname + '#bobine=' + encodeURIComponent(s.id);
const spoolCode = s => s.serial || String(s.id).slice(-6).toUpperCase();
async function ensureQR(){
  if (window.qrcode) return window.qrcode;
  await loadScript('vendor/qrcode.js'); if (!window.qrcode) throw new Error('qrcode'); return window.qrcode;
}
function spoolDlg(s){
  const rsv = reservations().sp[s.id] || 0, [t, c] = spoolStatus(s);
  const jobs = S.jobs.filter(j => usesOf(j).some(u => u.spoolId === s.id)).sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 5);
  openDlg(`${s.serial ? s.serial + ' · ' : ''}${spoolLabel(s)}`, `<div class="spool-q">${swatch(s.hex)}<div><b>${esc(s.brand || 'Sem marca')}</b> · ${esc(s.material)}${s.diameter ? ' · ' + esc(s.diameter) + ' mm' : ''} <span class="pill ${c}">${t}</span><small class="muted mono">Código ${esc(spoolCode(s))}</small></div></div>
    ${dryMats().some(x => String(s.material || '').toUpperCase().startsWith(x)) ? `<p class="${needsDry(s) ? 'badbox' : 'okbox'}" style="margin:0">${needsDry(s) ? 'Precisa de secar antes de usar' : 'Seca'} (${esc(dryText(s))}). <button type="button" class="btn sm" data-act="spool-dried" data-id="${s.id}">Sequei hoje</button></p>` : ''}
    <dl class="meta"><dt>Restante</dt><dd class="num">${num(spoolRemain(s))} / ${num(s.weight)} g</dd>${rsv ? `<dt>Reservado na fila</dt><dd class="num ${rsv > spoolRemain(s) + .5 ? 'neg-txt' : ''}">${num(rsv)} g</dd>` : ''}<dt>Preço</dt><dd>${eur(spoolEurKg(s))}/kg</dd><dt>Comprada</dt><dd>${fmtDate(s.bought)}</dd></dl>
    ${jobs.length ? `<h3>Últimas impressões</h3><ul class="alerts">${jobs.map(j => `<li><span class="pill ${j.result === 'sucesso' ? 'ok' : 'bad'}">${j.result === 'sucesso' ? 'OK' : 'Falha'}</span><div class="txt">${esc(j.name)}<small>${fmtDate(j.date)} · ${num(usesOf(j).filter(u => u.spoolId === s.id).reduce((a, u) => a + u.grams, 0))} g</small></div></li>`).join('')}</ul>` : ''}`,
  {submit:'', extra:`<div class="actions"><button type="button" class="btn" data-act="edit-spool" data-id="${s.id}">Editar</button><button type="button" class="btn primary" data-act="weigh" data-id="${s.id}">Pesar</button></div>`});
}
function labelsDlg(only){
  const list = [...S.spools].sort((a, b) => spoolLabel(a).localeCompare(spoolLabel(b), 'pt'));
  openDlg('Etiquetas das bobines', `<p style="margin:0">Cada bobine tem um número de série único (ex.: B0007). Cole a etiqueta na bobine e leia o código com o botão <b>Ler código</b> da aplicação, para abrir a ficha da bobine ou escolhê-la numa impressão.</p>
    <div class="row">${F('lb-kind', 'Código', sel('lb-kind', [['bar', 'Código de barras com o número de série'], ['qr', 'Código QR (abre a app com a câmara normal do telemóvel)']], 'bar'))}${F('lb-fmt', 'Formato', sel('lb-fmt', [['a4', 'Folha A4 com 21 etiquetas (63,5 × 38,1 mm)'], ['50x30', 'Rolo de etiquetas 50 × 30 mm (uma por página)']], 'a4'))}<div class="field" id="lb-skip-w">${`<label for="lb-skip">Começar na etiqueta nº</label>${inp('lb-skip', 1, 'number', 'min="1" max="21" step="1"')}<span class="hint">Para aproveitar folhas já usadas.</span>`}</div></div>
    <div class="lb-list">${list.map(s => `<label class="check"><input type="checkbox" data-lb="${s.id}" ${only ? (s.id === only ? 'checked' : '') : spoolRemain(s) > 0 ? 'checked' : ''}> ${swatch(s.hex)} <b class="mono">${esc(s.serial || '')}</b> ${esc(spoolLabel(s))} <small class="muted">${esc(s.brand || '')} · ${num(spoolRemain(s))} g</small></label>`).join('')}</div>
    <p class="muted" id="lb-out" style="margin:0"></p>`,
  {wide:true, submit:'Gerar PDF', input: () => { $('#lb-skip-w').hidden = val('lb-fmt') !== 'a4'; const n = document.querySelectorAll('[data-lb]:checked').length; $('#lb-out').textContent = `${n} etiqueta${n === 1 ? '' : 's'}${val('lb-fmt') === 'a4' && n ? ` · ${Math.ceil((n + Math.max(0, numv('lb-skip') - 1)) / 21)} folha(s)` : ''}`; },
   handler: async () => {
    const ids = [...document.querySelectorAll('[data-lb]:checked')].map(i => i.dataset.lb), sel = ids.map(id => S.spools.find(x => x.id === id)).filter(Boolean);
    if (!sel.length){ toast('Escolha pelo menos uma bobine.'); return; }
    const kind = val('lb-kind');
    for (const x of sel.filter(x => !x.serial)) await put('spools', x);
    sel.splice(0, sel.length, ...ids.map(id => S.spools.find(x => x.id === id)).filter(Boolean));
    let jsPDF, qr; try{ jsPDF = await ensureJsPDF(); qr = await ensureQR(); if (kind === 'bar') await ensureBarcode(); }catch(e){ toast('Não foi possível carregar o gerador de PDF. Verifique a ligação.'); return; }
    const doc = labelsPdf(jsPDF, qr, sel, val('lb-fmt'), Math.min(21, Math.max(1, Math.round(numv('lb-skip')))) - 1, kind);
    await downloads.save({filename:`etiquetas-bobines-${today()}.pdf`, data:doc.output('blob')}); closeDlg(); toast('PDF das etiquetas criado.');
  }});
}
function drawQR(doc, qrcode, text, x, y, size){
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), m = size / (n + 4); doc.setFillColor(0, 0, 0);
  for (let r = 0; r < n; r++){ let c = 0; while (c < n){ if (!q.isDark(r, c)){ c++; continue; } let e = c; while (e < n && q.isDark(r, e)) e++; doc.rect(x + (c + 2) * m, y + (r + 2) * m, (e - c) * m, m + .02, 'F'); c = e; } }
}
function drawBarLabel(doc, s, x, y, w, h){
  const pad = h * .08, f = h / 38.1, bh = 10.5 * f, by = y + h - pad - bh, tw = w * .56;
  let cy = y + pad + 3.4 * f;
  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11 * f); doc.text(pdfT(doc.splitTextToSize(pdfT(s.material || ''), tw)[0]), x + pad, cy); cy += 4.2 * f;
  doc.setFontSize(8.5 * f); doc.text(pdfT(doc.splitTextToSize(pdfT(String(s.color || '').replace(/\s*\(exemplo\)/, '')), tw)[0] || ''), x + pad, cy); cy += 3.6 * f;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.8 * f); doc.setTextColor(70);
  doc.text(pdfT(doc.splitTextToSize(pdfT([s.brand, `${num(s.weight)} g`, s.diameter ? s.diameter + ' mm' : ''].filter(Boolean).join(' · ')), tw)[0] || ''), x + pad, cy);
  const [r, g, b] = hexRgb(s.hex || '#ffffff'); doc.setFillColor(r, g, b); doc.setDrawColor(150); doc.setLineWidth(.2); doc.roundedRect(x + w - pad - 4.5 * f, y + pad, 4.5 * f, 4.5 * f, .8, .8, 'FD');
  doc.setTextColor(10); doc.setFont('helvetica', 'bold'); doc.setFontSize(17 * f); doc.text(pdfT(s.serial || ''), x + w - pad, y + pad + 11.5 * f, {align:'right'});
  drawBarcode(doc, s.serial || spoolCode(s), x + pad * .5, by, w - pad, bh);
}
function drawLabel(doc, qrcode, s, x, y, w, h, kind){
  if (kind === 'bar') return drawBarLabel(doc, s, x, y, w, h);
  const pad = h * .07, qs = h - pad * 2, f = h / 38.1, tx = x + pad + qs + pad * .6, tw = x + w - pad - tx;
  drawQR(doc, qrcode, spoolUrl(s), x, y + pad * .4, qs + pad * 1.2);
  const [r, g, b] = hexRgb(s.hex || '#ffffff'); doc.setFillColor(r, g, b); doc.setDrawColor(150); doc.setLineWidth(.2); doc.roundedRect(x + w - pad - 5 * f, y + pad, 5 * f, 5 * f, .8, .8, 'FD');
  let cy = y + pad + 3.6 * f;
  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(12 * f); doc.text(pdfT(s.material || ''), tx, cy); cy += 4.6 * f;
  doc.setFontSize(9.5 * f); doc.splitTextToSize(pdfT(String(s.color || '').replace(/\s*\(exemplo\)/, '')), tw).slice(0, 2).forEach(l => { doc.text(l, tx, cy); cy += 3.9 * f; });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5 * f); doc.setTextColor(70);
  [s.brand, `${num(s.weight)} g${s.diameter ? ' · ' + s.diameter + ' mm' : ''}`, s.bought ? 'Compra ' + s.bought.slice(8, 10) + '/' + s.bought.slice(5, 7) + '/' + s.bought.slice(2, 4) : ''].filter(Boolean).forEach(l => { if (cy < y + h - pad - 3.5 * f){ doc.text(pdfT(doc.splitTextToSize(pdfT(l), tw)[0]), tx, cy); cy += 3.3 * f; } });
  doc.setFont('courier', 'bold'); doc.setFontSize(7 * f); doc.setTextColor(20); doc.text(spoolCode(s), tx, y + h - pad);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(5.5 * f); doc.setTextColor(120); doc.text(pdfT(settings().company), x + w - pad, y + h - pad, {align:'right'});
}
function labelsPdf(jsPDF, qrcode, list, fmt, skip, kind){
  if (fmt === '50x30'){
    const doc = new jsPDF({unit:'mm', format:[50, 30], orientation:'landscape'});
    list.forEach((s, i) => { if (i) doc.addPage([50, 30], 'landscape'); drawLabel(doc, qrcode, s, 0, 0, 50, 30, kind); });
    return doc;
  }
  const doc = new jsPDF({unit:'mm', format:'a4'}), W = 63.5, H = 38.1, L = 7.2, T = 15.15, PX = 66.04;
  list.forEach((s, i) => { const k = i + skip, pos = k % 21; if (k && pos === 0) doc.addPage(); drawLabel(doc, qrcode, s, L + (pos % 3) * PX, T + Math.floor(pos / 3) * H, W, H, kind); });
  return doc;
}
function weighForm(s){
  s = cp(s);
  openDlg('Pesar bobine', `<p style="margin:0">${esc(spoolLabel(s))} · restante registado <b class="num">${num(spoolRemain(s))} g</b></p>
    <div class="row">${F('w-gross', 'Peso na balança (g)', inp('w-gross', '', 'number', 'min="0" step="1" autofocus'))}${F('w-tare', 'Bobine vazia (g)', inp('w-tare', s.tare || 0, 'number', 'min="0" step="1"'))}</div>
    <p class="muted" id="w-out" style="margin:0">Pese a bobine com o filamento para corrigir o valor restante.</p>`,
  {submit:'Atualizar restante', input: () => { const g = numv('w-gross'); $('#w-out').textContent = g ? `Novo restante: ${num(Math.max(0, g - numv('w-tare')))} g` : 'Pese a bobine com o filamento para corrigir o valor restante.'; },
   handler: async () => { const g = numv('w-gross'); if (!g){ toast('Indique o peso na balança.'); return; } s.tare = numv('w-tare'); s.remaining = Math.max(0, g - s.tare); await put('spools', s); closeDlg(); toast('Restante atualizado.'); }});
}

function printerForm(p){
  const isNew = !p; p = p ? cp(p) : {id:uid(), name:'', model:'', watts:120, price:400, life:5000, hours:0, status:'ativa', tasks: DEFAULT_TASKS.map(([n, i, u, id]) => ({id:uid(), name:n, interval:i, intervalDays:id || 0, unit:u, last:0, lastDate:today()}))};
  const taskRow = t => { const u = t.unit === 'd' || t.unit === 'hd' ? t.unit : 'h'; return `<div class="row task-row" data-id="${t.id}">${F('t-n-' + t.id, 'Tarefa', inp('t-n-' + t.id, t.name))}${F('t-i-' + t.id, 'A cada', inp('t-i-' + t.id, t.interval, 'number', 'min="1" step="1"'), 'tf-n')}${F('t-u-' + t.id, 'Unidade', sel('t-u-' + t.id, [['h', 'horas de impressão'], ['d', 'dias'], ['hd', 'horas ou dias (o que vier primeiro)']], u), 'tf-u')}
    <div class="field tf-n" data-tl="hd" ${u === 'hd' ? '' : 'hidden'}><label for="t-id-${t.id}">ou a cada (dias)</label>${inp('t-id-' + t.id, t.intervalDays || 180, 'number', 'min="1" step="1"')}</div>
    <div class="field tf-l" data-tl="h hd" ${u === 'd' ? 'hidden' : ''}><label for="t-lh-${t.id}" title="Horas da máquina quando a tarefa foi feita">Última vez (horas)</label>${inp('t-lh-' + t.id, r2(+t.last || 0), 'number', 'min="0" step="0.1"')}</div>
    <div class="field tf-l" data-tl="d hd" ${u === 'h' ? 'hidden' : ''}><label for="t-ld-${t.id}">Última vez (data)</label>${inp('t-ld-' + t.id, t.lastDate || today(), 'date')}</div>
    ${S.stock.length ? `<div class="field tf-s"><label for="t-s-${t.id}">Gasta do stock</label>${sel('t-s-' + t.id, [['', 'Nada']].concat([...S.stock].sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(x => [x.id, x.name])), t.stockId || '')}</div><div class="field tf-n"><label for="t-sq-${t.id}">Qtd.</label>${inp('t-sq-' + t.id, t.stockQty ?? 1, 'number', 'min="0" step="any"')}</div>` : ''}
    <button type="button" class="btn ghost" data-act="rm-row" aria-label="Remover tarefa">✕</button></div>`; };
  openDlg(isNew ? 'Nova impressora' : 'Editar impressora', `
    <div class="row">${F('p-name', 'Nome', inp('p-name', p.name, 'text', 'placeholder="ex.: Bambu P1S nº1"'))}${F('p-model', 'Modelo', inp('p-model', p.model))}${F('p-status', 'Estado', sel('p-status', [['ativa', 'Ativa'], ['manutencao', 'Em manutenção'], ['parada', 'Parada']], p.status))}</div>
    <div class="row">${F('p-watts', 'Consumo médio (W)', inp('p-watts', p.watts, 'number', 'min="0" step="1"'))}${F('p-price', 'Preço de compra (€)', inp('p-price', p.price, 'number', 'min="0" step="1"'))}${F('p-life', 'Vida útil estimada (h)', inp('p-life', p.life, 'number', 'min="1" step="100"'))}${F('p-hours', 'Horas acumuladas', inp('p-hours', p.hours, 'number', 'min="0" step="0.1"'))}</div>
    <p class="muted" style="margin:0">Desgaste por hora usado nos orçamentos: <b class="num" id="p-wear"></b></p>
    <h3>Plano de manutenção</h3>
    <div id="task-rows" class="items">${(p.tasks || []).map(taskRow).join('')}</div>
    <div><button type="button" class="btn sm" data-act="add-task">Adicionar tarefa</button></div>`,
  {wide:true, input: () => { const l = numv('p-life'); $('#p-wear').textContent = l ? eur(numv('p-price') / l) : '—';
    document.querySelectorAll('.task-row').forEach(r => { const u = val('t-u-' + r.dataset.id); r.querySelectorAll('[data-tl]').forEach(f => f.hidden = !f.dataset.tl.split(' ').includes(u)); }); },
   handler: async () => {
    if (!val('p-name').trim()){ toast('Indique o nome da impressora.'); return; }
    Object.assign(p, {name:val('p-name').trim(), model:val('p-model').trim(), status:val('p-status'), watts:numv('p-watts'), price:numv('p-price'), life:numv('p-life'), hours:numv('p-hours')});
    p.tasks = [...document.querySelectorAll('.task-row')].map(r => { const id = r.dataset.id; return {id, name:val('t-n-' + id).trim(), interval:Math.round(numv('t-i-' + id)), intervalDays:Math.round(numv('t-id-' + id)), unit:['d', 'hd'].includes(val('t-u-' + id)) ? val('t-u-' + id) : 'h', last:numv('t-lh-' + id), lastDate:val('t-ld-' + id) || today(), stockId:$('#t-s-' + id) ? val('t-s-' + id) : (p.tasks || []).find(x => x.id === id)?.stockId || '', stockQty:$('#t-sq-' + id) ? numv('t-sq-' + id) : 1}; }).filter(t => t.name && t.interval && (t.unit !== 'hd' || t.intervalDays));
    await put('printers', p); closeDlg(); toast(isNew ? 'Impressora adicionada.' : 'Impressora atualizada.');
  }});
  printerForm.taskRow = taskRow;
}

function maintForm(printerId){
  maintForm.last = null;
  if (!S.printers.length){ toast('Adicione primeiro uma impressora.'); return; }
  const pid = printerId || S.printers[0].id;
  const taskOpts = id => { const p = S.printers.find(x => x.id === id); return (p ? p.tasks || [] : []).map(t => [t.id, t.name]).concat([['__outra', 'Outra intervenção']]); };
  const p0 = S.printers.find(x => x.id === pid);
  openDlg('Registar manutenção', `
    <div class="row">${F('m-printer', 'Impressora', sel('m-printer', S.printers.map(p => [p.id, p.name]), pid))}${F('m-task', 'Intervenção', sel('m-task', taskOpts(pid), ''))}</div>
    <div class="field" id="m-other-w" hidden><label for="m-other">Descrição</label>${inp('m-other', '', 'text', 'placeholder="ex.: Substituição do ventilador"')}</div>
    <div class="row">${F('m-date', 'Data', inp('m-date', today(), 'date'))}${F('m-hours', 'Horas da máquina', inp('m-hours', p0.hours || 0, 'number', 'min="0" step="0.1"'))}${F('m-cost', 'Outros custos (€)', inp('m-cost', 0, 'number', 'min="0" step="0.01"'))}</div>
    <div class="field"><label>Materiais do stock usados</label><div id="m-stk-w">${stockEditor('m', [])}</div><span class="hint" id="m-stk-h"></span></div>
    ${F('m-notes', 'Notas', '<textarea id="m-notes"></textarea>')}
    <label class="check"><input type="checkbox" id="m-reset" checked> Reiniciar o contador desta tarefa</label>`,
  {input: () => { $('#m-other-w').hidden = val('m-task') !== '__outra';
    const key = val('m-printer') + '|' + val('m-task');
    if (key !== maintForm.last){ maintForm.last = key; const t = ((S.printers.find(x => x.id === val('m-printer')) || {}).tasks || []).find(x => x.id === val('m-task')); $('#m-stk-w').innerHTML = stockEditor('m', t && t.stockId && stockById(t.stockId) ? [{stockId:t.stockId, qty:t.stockQty ?? 1}] : []); }
    const su = usesWithCost(readStock('m')); $('#m-stk-h').textContent = su.length ? `Descontado do stock ao registar · custo ${eur(stockCostOf(su))} (somado aos outros custos).` : ''; },
   handler: async () => {
    const p = cp(S.printers.find(x => x.id === val('m-printer'))), tid = val('m-task');
    const t = (p.tasks || []).find(x => x.id === tid);
    const name = t ? t.name : val('m-other').trim();
    if (!name){ toast('Descreva a intervenção.'); return; }
    const hoursAt = numv('m-hours');
    const su = usesWithCost(readStock('m'));
    await applyStock(null, su);
    await put('maint', {id:uid(), printerId:p.id, taskId:t ? t.id : '', task:name, date:val('m-date'), hoursAt, cost:r2(numv('m-cost') + stockCostOf(su)), stockUses:su, notes:val('m-notes').trim()});
    if (t && $('#m-reset').checked){ t.last = hoursAt; t.lastDate = val('m-date') || today(); await put('printers', p); }
    closeDlg(); toast('Manutenção registada.');
  }});
  maintForm.taskOpts = taskOpts;
}

function jobForm(j, prefill){
  if (!S.printers.length || !S.spools.length){ toast('Adicione primeiro uma impressora e uma bobine.'); return; }
  const isNew = !j, old = j ? cp(j) : null;
  j = j ? cp(j) : {id:uid(), date:today(), name:'', client:'', clientId:'', partId:'', qty:1, printerId:S.printers[0].id, spoolId:(S.spools.find(s => spoolRemain(s) > 0) || S.spools[0]).id, grams:0, hours:0, result:'sucesso', reason:'', quoteId:'', orderId:'', itemId:'', planId:'', notes:''};
  if (prefill) Object.entries(prefill).forEach(([k, v]) => { if (v !== undefined) j[k] = v; });
  const ordJ = j.orderId && S.orders.find(o => o.id === j.orderId);
  const jf = usesOf(j).map(u => ({spoolId:u.spoolId, mat:u.spoolId ? 's:' + u.spoolId : '', grams:u.grams}));
  const H = Math.floor(j.hours || 0), M = Math.round(((j.hours || 0) - H) * 60);
  let lastPart = j.partId, lastQty = j.qty || 1;
  openDlg(isNew ? 'Registar impressão' : 'Editar impressão', `
    ${ordJ ? `<p class="ctx">Encomenda <b class="mono">${esc(ordJ.number)}</b> · ${esc(clientName(ordJ) || 'sem cliente')}${j.planId ? ' · impressão planeada' : ''}. Se marcar "Falha", as unidades voltam a ficar por planear.</p>` : ''}
    <div class="row">${F('j-part', 'Peça do catálogo', `<select id="j-part"><option value="">— Escolher para preencher —</option>${[...S.parts].sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(p => `<option value="${p.id}" ${j.partId === p.id ? 'selected' : ''}>${esc(p.name)}${clientName(p) ? ' · ' + esc(clientName(p)) : ''}</option>`).join('')}</select>`)}${F('j-qty', 'Unidades nesta impressão', inp('j-qty', j.qty || 1, 'number', 'min="1" step="1"'))}</div>
    <details class="gimport"><summary>Ou ler os dados de um G-code</summary>${dropZone(false, 'Preenche a peça, o filamento gasto, o tempo e a bobine a partir do ficheiro do slicer.')}</details>
    <div class="row">${F('j-name', 'Peça / trabalho', inp('j-name', j.name, 'text', 'placeholder="ex.: Suporte de parede"'))}${F('j-date', 'Data', inp('j-date', j.date, 'date'))}</div>
    <div class="row">${F('j-printer', 'Impressora', sel('j-printer', S.printers.map(p => [p.id, p.name]), j.printerId))}</div>
    <div class="field"><label>Filamento gasto, por bobine (até ${MAXF})</label>${filEditor('j', jf.length ? jf : [{spoolId:(S.spools.find(s => spoolRemain(s) > 0) || S.spools[0]).id, mat:'', grams:0}], 'spool')}</div>
    <div class="row">${F('j-h', 'Tempo: horas', inp('j-h', H, 'number', 'min="0" step="1"'))}${F('j-m', 'minutos', inp('j-m', M, 'number', 'min="0" max="59" step="1"'))}</div>
    <div class="row">${F('j-result', 'Resultado', sel('j-result', [['sucesso', 'Sucesso'], ['falha', 'Falha']], j.result))}<div class="field" id="j-reason-w"><label for="j-reason">Motivo da falha</label>${sel('j-reason', [['', '—'], ...FAIL_CAUSES.map(x => [x, x]), ...(j.reason && !FAIL_CAUSES.includes(j.reason) ? [[j.reason, j.reason]] : [])], j.reason)}</div></div>
    <div class="row">${F('j-client', 'Cliente', sel('j-client', clientOpts([['', 'Sem cliente']]).concat(j.clientId || !j.client ? [] : [['__legacy', j.client + ' (sem ficha)']]), j.clientId || (j.client ? '__legacy' : '')))}${F('j-quote', 'Orçamento associado', sel('j-quote', [['', 'Nenhum']].concat(S.quotes.map(q => [q.id, `${q.number} · ${clientName(q)}`])), j.quoteId))}</div>
    ${F('j-notes', 'Notas', `<textarea id="j-notes">${esc(j.notes)}</textarea>`)}
    <p class="muted" style="margin:0">O filamento gasto é descontado de cada bobine e o tempo é somado às horas da impressora.<span id="j-stk"></span></p>`,
  {input: () => {
    $('#j-reason-w').hidden = val('j-result') !== 'falha';
    const pid = val('j-part'), qty = Math.max(1, numv('j-qty'));
    if (pid && (pid !== lastPart || qty !== lastQty)){
      const p = S.parts.find(x => x.id === pid);
      if (p){
        $('#j-name').value = p.name + (qty > 1 ? ` ×${qty}` : '');
        setHM('j', (+p.hours || 0) * qty);
        if (p.clientId && S.clients.some(c => c.id === p.clientId)) $('#j-client').value = p.clientId;
        setFils('j', filsToSpools(filsOf(p), qty));
      }
    }
    lastPart = pid; lastQty = qty;
    filsUpdated('j');
    const su = jobStock({...j, partId:val('j-part'), qty, result:val('j-result')});
    $('#j-stk').textContent = su.length ? ` Desconta também do stock: ${stockText(su)}.` : '';
  },
   handler: async () => {
    if (!val('j-name').trim()){ toast('Indique o nome da peça.'); return; }
    const uses = readFils('j').map(f => ({spoolId:f.spoolId || '', grams:r2(f.grams)})).filter(u => u.grams > 0 || u.spoolId);
    Object.assign(j, {name:val('j-name').trim(), date:val('j-date'), printerId:val('j-printer'), uses, spoolId:(uses[0] || {}).spoolId || '', grams:r2(sumG(uses)), hours:r2(numv('j-h') + numv('j-m') / 60),
      result:val('j-result'), reason:val('j-result') === 'falha' ? val('j-reason') : '', clientId:val('j-client').startsWith('__') ? '' : val('j-client'), client:val('j-client') === '__legacy' ? j.client : clientName({clientId:val('j-client')}), partId:val('j-part'), qty:Math.max(1, numv('j-qty')), quoteId:val('j-quote'), notes:val('j-notes').trim()});
    j.stockUses = jobStock(j, old && old.stockUses);
    await applyJob(old, j); await put('jobs', j);
    if (j.planId){ const pl = S.plan.find(x => x.id === j.planId); if (pl){ const c = cp(pl); c.status = j.result === 'sucesso' ? 'concluida' : 'falhada'; c.jobId = j.id; await put('plan', c); } }
    closeDlg(); toast(isNew ? 'Impressão registada.' : 'Impressão atualizada.');
  }});
  onGcode = r => {
    if (!val('j-name').trim() || $('#j-name').dataset.fromGcode) { $('#j-name').value = r.name; $('#j-name').dataset.fromGcode = '1'; }
    if (r.fils && r.fils.length) setFils('j', gcodeFils(r, 'spool'));
    if (r.hours){ const H = Math.floor(r.hours), M = Math.round((r.hours - H) * 60); $('#j-h').value = M === 60 ? H + 1 : H; $('#j-m').value = M === 60 ? 0 : M; }
    if (r.src || r.file){ const n = $('#j-notes'); const line = `G-code: ${r.file} (${srcLine(r)})`; if (!n.value.includes(line)) n.value = (n.value ? n.value + '\n' : '') + line; }
  };
}
// materiais do stock gastos numa impressão bem-sucedida (da peça da encomenda ou do catálogo)
function jobStock(j, prev){
  if (j.result !== 'sucesso') return [];
  const ord = j.orderId && S.orders.find(o => o.id === j.orderId), it = ord && prodUnits(ord).find(i => i.id === j.itemId);
  const src = it && it.mats ? it : S.parts.find(x => x.id === j.partId);
  return src ? usesWithCost(src.mats, Math.max(1, +j.qty || 1), prev) : [];
}
async function applyJob(oldJ, newJ){
  await applyStock(oldJ && oldJ.stockUses, newJ && newJ.stockUses);
  const g = {}, h = {};
  if (oldJ){ usesOf(oldJ).forEach(u => { if (u.spoolId) g[u.spoolId] = (g[u.spoolId] || 0) + u.grams; }); h[oldJ.printerId] = (h[oldJ.printerId] || 0) - (+oldJ.hours || 0); }
  if (newJ){ usesOf(newJ).forEach(u => { if (u.spoolId) g[u.spoolId] = (g[u.spoolId] || 0) - u.grams; }); h[newJ.printerId] = (h[newJ.printerId] || 0) + (+newJ.hours || 0); }
  for (const [id, d] of Object.entries(g)){ const s = S.spools.find(x => x.id === id); if (s && d){ const c = cp(s); c.remaining = r2((+c.remaining || 0) + d); await put('spools', c); } }
  for (const [id, d] of Object.entries(h)){ const p = S.printers.find(x => x.id === id); if (p && d){ const c = cp(p); c.hours = r2(Math.max(0, (+c.hours || 0) + d)); await put('printers', c); } }
}

/* ---------- leitura de G-code ---------- */
const DENS = {PLA:1.24, PETG:1.27, ABS:1.04, ASA:1.07, TPU:1.21, PC:1.20, PA:1.14, PVA:1.23, HIPS:1.04};
const sumList = s => String(s).split(/[,;]/).map(x => parseFloat(x)).filter(x => !isNaN(x)).reduce((a, b) => a + b, 0);
function parseDuration(s){
  s = String(s || '').trim(); let t = 0, any = false, m;
  const re = /(\d+(?:\.\d+)?)\s*([dhms])/gi;
  while ((m = re.exec(s))){ any = true; t += +m[1] * {d:86400, h:3600, m:60, s:1}[m[2].toLowerCase()]; }
  if (!any){ const p = s.split(':').map(Number); if (p.length >= 2 && p.every(x => !isNaN(x))) t = p.reduce((a, x) => a * 60 + x, 0); else if (/^\d+(\.\d+)?$/.test(s)) t = +s; }
  return t;
}
const g1 = (txt, re) => { const m = txt.match(re); return m ? m[1].trim() : null; };
function parseGcodeText(txt){
  const r = {slicer:'', grams:null, seconds:null, type:'', fils:[], layer:'', nozzle:'', thumb:'', estimated:false};
  // slicer
  let sl = g1(txt, /^;\s*generated by\s+(.+)$/im);
  if (sl) sl = sl.replace(/\s+on\s+\d{4}-.*$/i, '').replace(/\s+at\s+.*$/i, '');
  sl = sl || (g1(txt, /^;\s*((?:BambuStudio|OrcaSlicer|Bambu Studio)\s*[\d.]*)/im)) || (/Cura_SteamEngine\s*([\d.]+)/.test(txt) ? 'Ultimaker Cura ' + g1(txt, /Cura_SteamEngine\s*([\d.]+)/) : '') || (/Simplify3D/i.test(txt) ? 'Simplify3D' : '') || (/;FLAVOR:/.test(txt) ? 'Cura' : '');
  r.slicer = (sl || '').trim();
  // filamentos: listas por extrusora / ranhura do AMS (gramas, tipo, cor)
  const list = v => v === null ? [] : String(v).split(/[;,]/).map(x => x.replace(/"/g, '').trim());
  const nums = v => list(v).map(x => parseFloat(x)).map(x => isNaN(x) ? 0 : x);
  let gl = nums(g1(txt, /^;\s*filament used \[g\]\s*[:=]\s*([\d.,;\s]+)$/im));
  if (!gl.some(x => x > 0)) gl = nums(g1(txt, /^;\s*total filament (?:weight|used)\s*\[g\]\s*[:=]\s*([\d.,;\s]+)$/im));
  if (!gl.some(x => x > 0)) gl = nums(g1(txt, /^;\s*Plastic weights?:\s*([\d.,\s]+)\s*g/im));
  const types = list(g1(txt, /^;\s*filament_type\s*=\s*(.+)$/im) || g1(txt, /^;\s*filament_settings_id\s*=\s*(.+)$/im));
  const cols = list(g1(txt, /^;\s*filament_colou?r\s*=\s*(.+)$/im) || g1(txt, /^;\s*extruder_colou?r\s*=\s*(.+)$/im)).map(c => /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7).toUpperCase() : '');
  const diams = nums(g1(txt, /^;\s*filament_diameter\s*=\s*([\d.,;\s]+)$/im));
  const denss = nums(g1(txt, /^;\s*filament_density\s*=\s*([\d.,;\s]+)$/im));
  const typeAt = i => (types[i] || types[0] || '').replace(/^[^A-Za-z]*/, '').split(/\s+/)[0] || '';
  const densAt = i => denss[i] || DENS[typeAt(i).toUpperCase()] || 1.24;
  if (!gl.some(x => x > 0)){
    // sem gramas no ficheiro: calcular pelo comprimento ou volume de cada filamento
    let mm = nums(g1(txt, /^;\s*filament used \[mm\]\s*[:=]\s*([\d.,;\s]+)$/im));
    if (!mm.some(x => x > 0)) mm = nums(g1(txt, /^;\s*Filament used:\s*([\d.,m\s]+)$/im)).map(x => x * 1000);
    if (!mm.some(x => x > 0)) mm = nums(g1(txt, /^;\s*Filament length:\s*([\d.,\s]+)\s*mm/im));
    if (mm.some(x => x > 0)) gl = mm.map((x, i) => x * Math.PI * ((diams[i] || diams[0] || 1.75) / 2) ** 2 / 1000 * densAt(i));
    else {
      const vol = [...txt.matchAll(/;EXTRUDER_TRAIN\.(\d+)\.MATERIAL\.VOLUME_USED:([\d.]+)/g)];
      vol.forEach(m => { gl[+m[1]] = +m[2] / 1000 * densAt(+m[1]); });
    }
    if (gl.some(x => x > 0)) r.estimated = true;
  }
  r.fils = gl.map((x, i) => ({grams:r2(x || 0), type:typeAt(i), hex:cols[i] || ''})).filter(f => f.grams > 0);
  if (r.fils.length) r.grams = sumG(r.fils);
  r.type = [...new Set(r.fils.map(f => f.type).filter(Boolean))].join(' + ') || typeAt(0);
  r.layer = g1(txt, /^;\s*layer_height\s*=\s*([\d.]+)/im) || g1(txt, /^;\s*Layer height:\s*([\d.]+)/im) || '';
  r.nozzle = (g1(txt, /^;\s*nozzle_diameter\s*=\s*([\d.,]+)/im) || g1(txt, /^;EXTRUDER_TRAIN\.0\.NOZZLE\.DIAMETER:([\d.]+)/m) || '').split(',')[0];
  // tempo
  const t = g1(txt, /;\s*total estimated time:\s*([^;\n]+)/i) || g1(txt, /^;\s*estimated printing time \(normal mode\)\s*=\s*(.+)$/im)
    || g1(txt, /^;PRINT\.TIME:(\d+)/m) || g1(txt, /^;TIME:(\d+)/m) || g1(txt, /^;\s*Build time:\s*(.+)$/im)
    || g1(txt, /^;\s*(?:estimated )?print(?:ing)? time[^:=\n]*[:=]\s*([^\n;]+)$/im);
  if (t !== null){ const s = parseDuration(t); if (s > 0) r.seconds = s; }
  // miniatura (a mais pequena que seja legível)
  const th = [...txt.matchAll(/;\s*thumbnail(_JPG|_PNG)?\s+begin\s+(\d+)x(\d+)\s+\d+\s*\r?\n([\s\S]*?);\s*thumbnail(?:_JPG|_PNG)?\s+end/gi)]
    .map(m => ({w:+m[2], mime: m[1] && m[1].toUpperCase() === '_JPG' ? 'image/jpeg' : 'image/png', b64: m[4].replace(/^;\s?/gm, '').replace(/\s+/g, '')}))
    .filter(x => x.b64.length < 60000).sort((a, b) => Math.abs(a.w - 160) - Math.abs(b.w - 160));
  if (th[0]) r.thumb = `data:${th[0].mime};base64,${th[0].b64}`;
  return r;
}
async function readHeadTail(file){
  if (file.size <= 3e6) return await file.text();
  return (await file.slice(0, 1.5e6).text()) + '\n' + (await file.slice(file.size - 1.5e6).text());
}
const stem = n => n.replace(/\.(gcode\.3mf|3mf|gcode|gco|g)$/i, '');
async function parseFile(file){
  const name = file.name;
  if (/\.bgcode$/i.test(name)) throw new Error('G-code binário (.bgcode) não é suportado. No PrusaSlicer, desative "G-code binário" nas definições da impressora e exporte de novo.');
  if (/\.3mf$/i.test(name)){
    if (typeof JSZip === 'undefined') throw new Error('Não foi possível abrir ficheiros .3mf neste momento. Exporte como .gcode.');
    const zip = await JSZip.loadAsync(file);
    const plates = Object.keys(zip.files).filter(p => /^Metadata\/plate_\d+\.gcode$/i.test(p)).sort();
    if (!plates.length) throw new Error('Este .3mf não contém G-code. No slicer, faça "Fatiar" e exporte o ficheiro fatiado (.gcode.3mf).');
    let info = null;
    const cfg = zip.file('Metadata/slice_info.config');
    if (cfg){ try{ info = new DOMParser().parseFromString(await cfg.async('string'), 'application/xml'); }catch(e){} }
    const out = [];
    for (const p of plates){
      const n = p.match(/plate_(\d+)/)[1];
      const txt = await zip.file(p).async('string');
      const head = txt.length > 3e6 ? txt.slice(0, 1.5e6) + '\n' + txt.slice(-1.5e6) : txt;
      const r = parseGcodeText(head);
      if (info){
        const plate = [...info.querySelectorAll('plate')].find(pl => { const m = pl.querySelector('metadata[key="index"]'); return m && m.getAttribute('value') === n; });
        if (plate){
          const md = k => { const m = plate.querySelector(`metadata[key="${k}"]`); return m ? m.getAttribute('value') : null; };
          if (md('prediction') && +md('prediction') > 0) r.seconds = +md('prediction');
          const fl = [...plate.querySelectorAll('filament')].map(f => ({grams:r2(+f.getAttribute('used_g') || 0), type:(f.getAttribute('type') || '').trim(), hex:(/^#[0-9a-f]{6}/i.test(f.getAttribute('color') || '') ? f.getAttribute('color').slice(0, 7).toUpperCase() : '')})).filter(f => f.grams > 0);
          if (fl.length){ r.fils = fl; r.grams = sumG(fl); r.estimated = false; r.type = [...new Set(fl.map(f => f.type).filter(Boolean))].join(' + '); }
          else if (md('weight') && +md('weight') > 0){ r.grams = +md('weight'); r.estimated = false; if (r.fils.length === 1) r.fils[0].grams = r.grams; }
        }
      }
      if (!r.slicer) r.slicer = 'Bambu Studio / OrcaSlicer';
      for (const img of [`Metadata/plate_${n}_small.png`, `Metadata/plate_${n}.png`]){
        const z = zip.file(img); if (z){ const b = await z.async('base64'); if (b.length < 60000){ r.thumb = 'data:image/png;base64,' + b; break; } }
      }
      out.push({...r, file:name, name: plates.length > 1 ? `${stem(name)} — placa ${n}` : stem(name)});
    }
    return out.map(finishParse);
  }
  const r = parseGcodeText(await readHeadTail(file));
  return [finishParse({...r, file:name, name:stem(name)})];
}
function finishParse(r){
  if (!r.fils.length && r.grams) r.fils = [{grams:r2(r.grams), type:r.type.split(' + ')[0] || '', hex:''}];
  r.tooMany = r.fils.length > MAXF ? r.fils.length : 0; r.fils = r.fils.slice(0, MAXF);
  if (r.grams === null && r.seconds === null) throw new Error('Não encontrei o peso nem o tempo neste ficheiro. Exporte o G-code do slicer (PrusaSlicer, OrcaSlicer, Bambu Studio, Cura ou Simplify3D) sem pós-processamento que remova os comentários.');
  return {...r, grams: r2(r.grams || 0), hours: r2((r.seconds || 0) / 3600), missing: r.grams === null ? 'peso' : r.seconds === null ? 'tempo' : ''};
}
function matchMat(type, grams){
  const mo = matOptions(), T = (type || '').toUpperCase(), mats = Object.keys(settings().matPrices);
  const base = T && (mats.find(m => m.toUpperCase() === T) || mats.find(m => T.startsWith(m.toUpperCase())) || mats.find(m => T.includes(m.toUpperCase())));
  if (base){
    const sp = S.spools.filter(s => s.material === base && spoolRemain(s) >= grams).sort((a, b) => spoolRemain(b) - spoolRemain(a))[0];
    return sp ? 's:' + sp.id : 'm:' + base;
  }
  return mo[0] ? mo[0][0] : '';
}
const srcLine = r => [r.slicer || 'Slicer desconhecido', r.type, r.layer ? `camada ${num(+r.layer, 2)} mm` : '', r.nozzle ? `bico ${num(+r.nozzle, 1)} mm` : ''].filter(Boolean).join(' · ');
async function readGcodeInto(files, onEach){
  const log = $('#g-log');
  for (const f of files){
    const li = document.createElement('li'); li.textContent = `A ler ${f.name}…`; log && log.append(li);
    try{
      const res = await parseFile(f);
      res.forEach(onEach);
      li.className = res.some(r => r.missing || r.estimated || r.tooMany) ? 'warn' : 'ok';
      li.innerHTML = res.map(r => `<b>${esc(r.name)}</b> — ${r.fils.length > 1 ? `${r.fils.length} filamentos ${r.fils.map(f => swatch(f.hex)).join('')} · ` : ''}${num(r.grams, 1)} g${r.estimated ? ' (calculado pelo comprimento do filamento)' : ''} · ${hm(r.hours)}${r.missing ? ` · <b>falta o ${r.missing}, preencha à mão</b>` : ''}${r.tooMany ? ` · <b>o ficheiro tem ${r.tooMany} filamentos; ficaram os primeiros ${MAXF}</b>` : ''}`).join('<br>');
    }catch(err){ li.className = 'bad'; li.textContent = `${f.name}: ${err && err.message ? err.message : 'não foi possível ler o ficheiro.'}`; }
  }
  onInput && onInput();
}
const dropZone = (multi, hint) => `<div class="drop" id="g-drop"><div class="txt"><b>Arraste o G-code para aqui</b><small>${hint}</small></div>
  <label class="btn sm file-btn">Escolher ficheiro${multi ? 's' : ''}<input type="file" id="g-file" ${multi ? 'multiple' : ''} accept=".gcode,.gco,.g,.3mf,.bgcode"></label><ul class="glog" id="g-log"></ul></div>`;

function nextQuoteNumber(){
  const y = today().slice(0, 4), n = S.quotes.filter(q => (q.number || '').startsWith(`ORC-${y}-`)).map(q => +q.number.split('-')[2] || 0);
  return `ORC-${y}-${String((n.length ? Math.max(...n) : 0) + 1).padStart(3, '0')}`;
}
function matOptions(){
  const sp = S.spools.filter(s => spoolRemain(s) > 0).map(s => { const m = spoolLib(s); return ['s:' + s.id, `${s.serial ? s.serial + ' · ' : ''}${spoolLabel(s)}${m ? ` · ${m.name} ${eur(m.eurKg)}/kg` : ''}`]; });
  const gen = libMats().map(m => ['m:' + m.id, `${m.name} (sem bobine) · ${eur(m.eurKg)}/kg`]);
  return sp.concat(gen);
}
const genericOptions = () => libMats().map(m => ['m:' + m.id, `${m.name} · ${eur(m.eurKg)}/kg`]);
const firstMat = () => 'm:' + ((libMats()[0] || {}).id || 'PLA');
// tipo lido do G-code → material da biblioteca (nome igual, depois tipo)
function matchType(type){
  const L = libMats(), T = (type || '').toUpperCase(), up = x => (x || '').toUpperCase();
  const m = T && (L.find(x => up(x.name) === T) || L.find(x => up(x.type) === T) || L.find(x => x.type && T.startsWith(up(x.type))) || L.find(x => x.type && T.includes(up(x.type))));
  return m ? 'm:' + m.id : firstMat();
}
// filamentos de uma peça só com materiais da biblioteca (converte bobines antigas no material delas)
const libFils = fs => fs.map(f => { if (!f.mat || !f.mat.startsWith('s:')) return f; const sp = S.spools.find(x => x.id === f.mat.slice(2)), m = spoolLib(sp); return {...f, mat:m ? 'm:' + m.id : firstMat(), hex:f.hex || (sp ? sp.hex : '')}; });
const matType = code => !code ? '' : code.startsWith('m:') ? ((libFind(code.slice(2)) || {}).type || code.slice(2)) : ((S.spools.find(s => s.id === code.slice(2)) || {}).material || '');
const hmInputs = (pre, hours, label = 'Tempo de impressão') => { const H = Math.floor(hours || 0), M = Math.round(((hours || 0) - H) * 60); return F(pre + '-h', `${label}: horas`, inp(pre + '-h', M === 60 ? H + 1 : H, 'number', 'min="0" step="1"')) + F(pre + '-m', 'minutos', inp(pre + '-m', M === 60 ? 0 : M, 'number', 'min="0" max="59" step="1"')); };
const readHM = pre => r2(numv(pre + '-h') + numv(pre + '-m') / 60);
const setHM = (pre, h) => { const H = Math.floor(h), M = Math.round((h - H) * 60); $('#' + pre + '-h').value = M === 60 ? H + 1 : H; $('#' + pre + '-m').value = M === 60 ? 0 : M; };
const thumbImg = (t, size = 40) => t ? `<img class="thumb" src="${esc(t)}" alt="" width="${size}" height="${size}">` : `<span class="thumb ph" style="width:${size}px;height:${size}px"></span>`;
const clientOpts = (extra = []) => extra.concat([...S.clients].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt')).map(c => [c.id, c.name + (c.nif ? ` · NIF ${c.nif}` : '')]));

/* ---------- editor de filamentos (peças, impressões planeadas e registos) ---------- */
// kind 'mat': material genérico ou bobine + gramas · kind 'spool': bobine a gastar + gramas
const FILED = {};
let filSeq = 0;
function filEditor(pre, fils, kind = 'mat'){
  FILED[pre] = {kind};
  return `<div class="fils" id="${pre}-fils">${fils.slice(0, MAXF).map((f, k) => filRow(pre, f, k)).join('')}</div>
    <div class="fils-foot"><button type="button" class="btn sm" data-act="fil-add" data-pre="${pre}">Adicionar filamento</button><span class="muted" id="${pre}-ftot"></span></div>`;
}
function filOpts(pre, f){
  if (FILED[pre].kind === 'spool'){
    const o = spoolOptsFor(f.mat || '', f.grams).map(x => x[0] === '' ? ['', 'Sem bobine (não desconta stock)'] : x);
    if (f.spoolId && !o.some(x => x[0] === f.spoolId)) o.push([f.spoolId, matLabel('s:' + f.spoolId)]);
    return o;
  }
  const o = genericOptions();
  if (f.mat && !o.some(x => x[0] === f.mat)) o.unshift([f.mat, matLabel(f.mat)]);
  return o;
}
function filRow(pre, f, k){
  const key = 'f' + (++filSeq), spool = FILED[pre].kind === 'spool';
  const hex = spool ? (spoolHex(f.spoolId) || f.hex) : (matHex(f.mat) || f.hex);
  return `<div class="filrow" data-k="${key}" data-mat="${esc(f.mat || '')}" data-hex="${esc(f.hex || '')}">${swatch(hex)}<span class="fn num">${k + 1}</span>
    ${sel(`${pre}-fm-${key}`, filOpts(pre, f), spool ? (f.spoolId || '') : f.mat)}
    <input id="${pre}-fg-${key}" type="number" min="0" step="0.1" value="${esc(r2(f.grams))}" aria-label="Gramas do filamento ${k + 1}"><span class="u">g</span>
    ${spool ? `<button type="button" class="btn ghost sm scan-btn" data-act="scan-sel" data-sel="${pre}-fm-${key}" aria-label="Ler o código da bobine com a câmara">${SCAN_ICON}</button>` : ''}<button type="button" class="btn ghost sm" data-act="fil-rm" aria-label="Remover filamento">✕</button></div>`;
}
function readFils(pre){
  const spool = (FILED[pre] || {}).kind === 'spool';
  return [...document.querySelectorAll(`#${pre}-fils .filrow`)].map(r => {
    const k = r.dataset.k, v = val(`${pre}-fm-${k}`), g = numv(`${pre}-fg-${k}`);
    if (spool){ const sp = S.spools.find(x => x.id === v); return {spoolId:v, mat:sp ? 's:' + sp.id : (r.dataset.mat || ''), grams:g, hex:sp ? sp.hex : (r.dataset.hex || '')}; }
    return {mat:v, grams:g, hex:matHex(v) || r.dataset.hex || ''};
  });
}
function setFils(pre, fils){ const box = $(`#${pre}-fils`); if (!box) return; box.innerHTML = fils.slice(0, MAXF).map((f, k) => filRow(pre, f, k)).join(''); filsUpdated(pre); }
function filsUpdated(pre){
  if (!FILED[pre]) return;
  const rows = [...document.querySelectorAll(`#${pre}-fils .filrow`)], spool = FILED[pre].kind === 'spool';
  rows.forEach((r, i) => {
    r.querySelector('.fn').textContent = i + 1;
    const v = val(`${pre}-fm-${r.dataset.k}`), hex = spool ? spoolHex(v) || r.dataset.hex : matHex(v) || r.dataset.hex;
    r.querySelector('.sw').style.background = hex || 'transparent';
  });
  const t = $(`#${pre}-ftot`); if (t) t.textContent = `${rows.length} ${rows.length === 1 ? 'filamento' : 'filamentos'} · total ${num(sumG(readFils(pre)), 1)} g${rows.length >= MAXF ? ` · máximo de ${MAXF}` : ''}`;
  const add = document.querySelector(`[data-act="fil-add"][data-pre="${pre}"]`); if (add) add.disabled = rows.length >= MAXF;
}
function filAdd(pre){
  const rows = document.querySelectorAll(`#${pre}-fils .filrow`); if (rows.length >= MAXF){ toast(`Cada peça pode ter no máximo ${MAXF} filamentos.`); return; }
  const last = readFils(pre).slice(-1)[0];
  const f = FILED[pre].kind === 'spool' ? {spoolId:'', mat:last ? last.mat : '', grams:0} : {mat:last ? last.mat : firstMat(), grams:0};
  const w = document.createElement('div'); w.innerHTML = filRow(pre, f, rows.length); $(`#${pre}-fils`).append(w.firstElementChild);
  filsUpdated(pre); onInput && onInput();
}
function filRm(btn){
  const box = btn.closest('.fils'), pre = box.id.replace(/-fils$/, '');
  if (box.querySelectorAll('.filrow').length <= 1){ toast('A peça precisa de pelo menos um filamento.'); return; }
  btn.closest('.filrow').remove(); filsUpdated(pre); onInput && onInput();
}
// filamentos lidos do G-code → material genérico (peças) ou bobine mais parecida (registos)
const gcodeFils = (r, kind, scale = 1) => (r.fils || []).map(f => {
  const mat = matchType(f.type), grams = r2(f.grams * scale);
  if (kind !== 'spool') return {mat, grams, hex:f.hex};
  const sp = bestSpool(mat.slice(2), f.hex, grams);
  return {spoolId:sp ? sp.id : '', mat:sp ? 's:' + sp.id : mat, grams, hex:f.hex};
});
// filamentos de uma peça → bobines sugeridas para imprimir qty unidades
const filsToSpools = (fils, qty = 1) => filsOf({fils}).map(f => {
  const grams = r2(f.grams * qty);
  if (f.mat && f.mat.startsWith('s:') && S.spools.some(s => s.id === f.mat.slice(2))) return {...f, grams, spoolId:f.mat.slice(2)};
  const sp = bestSpool(matType(f.mat), f.hex, grams);
  return {...f, grams, spoolId:sp ? sp.id : ''};
});

/* ---------- clientes ---------- */
function clientForm(c, after){
  const isNew = !c; c = c ? cp(c) : {id:uid(), name:'', nif:'', email:'', phone:'', address:'', notes:''};
  const qs = isNew ? [] : S.quotes.filter(q => q.clientId === c.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  openDlg(isNew ? 'Novo cliente' : 'Editar cliente', `
    <div class="row">${F('c-name', 'Nome / empresa', inp('c-name', c.name, 'text', 'required'))}${F('c-nif', 'NIF', inp('c-nif', c.nif, 'text', 'inputmode="numeric" maxlength="12"'))}</div>
    <div class="row">${F('c-email', 'Email', inp('c-email', c.email, 'email'))}${F('c-phone', 'Telefone', inp('c-phone', c.phone, 'tel'))}</div>
    ${F('c-address', 'Morada', `<textarea id="c-address">${esc(c.address)}</textarea>`)}
    <div class="row">${F('c-source', 'Como nos conheceu', sel('c-source', [['', '—'], ...SOURCES.map(x => [x, x])], c.source || ''))}<label class="check" style="align-self:end"><input type="checkbox" id="c-reseller" ${c.reseller ? 'checked' : ''}> Revendedor / loja</label>${F('c-rdisc', 'Desconto de revenda (%)', inp('c-rdisc', c.resaleDisc ?? 30, 'number', 'min="0" max="90" step="1"'))}</div>
    ${F('c-notes', 'Notas', `<textarea id="c-notes">${esc(c.notes)}</textarea>`)}
    ${qs.length ? `<h3>Orçamentos deste cliente</h3><ul class="alerts">${qs.map(q => `<li><span class="pill ${(QSTATUS[q.status] || [])[1] || ''}">${(QSTATUS[q.status] || ['—'])[0]}</span><div class="txt">${esc(q.number)}<small>${fmtDate(q.date)}</small></div><b class="num">${eur(calcQuote(q).total)}</b></li>`).join('')}</ul>` : ''}`,
  {handler: async () => {
    if (!val('c-name').trim()){ toast('Indique o nome do cliente.'); return; }
    Object.assign(c, {name:val('c-name').trim(), nif:val('c-nif').trim(), email:val('c-email').trim(), phone:val('c-phone').trim(), address:val('c-address').trim(), notes:val('c-notes').trim(), source:val('c-source'), reseller:$('#c-reseller').checked, resaleDisc:numv('c-rdisc')});
    if (isNew && !c.createdAt) c.createdAt = today();
    await put('clients', c); closeDlg(); toast(isNew ? 'Cliente criado.' : 'Cliente atualizado.');
    if (after) after(c);
  }});
}

/* ---------- peças ---------- */
function partPrice(p){
  const s = settings();
  return calcQuote({priceRef:'lib', vatMode:'incl', printerId:(S.printers[0] || {}).id, failure:s.failure, margin:s.margin, laborRate:s.labor, items:[{...(isArt(p) ? expandArt(p) : p), qty:1, disc:0}]}).lines[0].net;
}
// taxa de IVA de uma peça/artigo (a das Definições se não tiver uma própria)
const vatOf = p => p && p.vatRate != null && p.vatRate !== '' ? +p.vatRate : +settings().vat || 0;
// custo e preço sugerido com IVA (custo + margem das Definições + IVA), ignorando o preço definido
function partCalc(p){
  const l = calcQuote({priceRef:'lib', vatMode:'incl', printerId:(S.printers[0] || {}).id, failure:settings().failure, margin:settings().margin, laborRate:settings().labor, items:[{...p, price:null, qty:1, disc:0}]}).lines[0];
  return {cost:l.unitCost, price:l.unitPrice, rate:l.vatRate};
}
// custo de produção de uma unidade (artigo: soma das peças, materiais, passos e outros custos)
const unitCostOf = p => partCalc(isArt(p) ? {...expandArt(p), fixedPrice:null} : {...p, price:null}).cost;
// lucro de um preço com IVA: tira o IVA e o custo
const profitOf = (priceIncl, cost, rate) => priceIncl / (1 + (+rate || 0) / 100) - cost;
function partForm(p, opts = {}){
  const isNew = !p, s = settings();
  if (p){ p = cp(p); p.fils = libFils(filsOf(p)); }
  p = p ? cp(p) : {id:uid(), name:'', ref:'', clientId:opts.clientId || '', fils:[{mat:firstMat(), grams:0, hex:''}], hours:0, laborH:0, notes:'', src:null, thumb:''};
  if (!p.gthumb && p.thumb && !p.img) p.gthumb = p.thumb;
  const srcBox = () => p.src ? `${thumbImg(p.gthumb || p.thumb, 56)}<span>Dados do ficheiro <b>${esc(p.src.file)}</b><br>${esc(srcLine(p.src))}${p.src.estimated ? ' · peso calculado pelo comprimento' : ''}</span>` : '';
  openDlg(isNew ? 'Nova peça' : 'Editar peça', `
    ${dropZone(false, 'Preenche o filamento, o tempo e o material a partir do ficheiro do slicer (.gcode ou .gcode.3mf).')}
    <div class="src-box" id="pt-src" ${p.src ? '' : 'hidden'}>${srcBox()}</div>
    <div class="row">${F('pt-name', 'Nome da peça', inp('pt-name', p.name, 'text', 'placeholder="ex.: Suporte de parede"'))}${F('pt-ref', 'Referência', inp('pt-ref', p.ref, 'text', 'placeholder="opcional"'))}${F('pt-client', 'Cliente', sel('pt-client', clientOpts([['', 'Geral (todos os clientes)']]), p.clientId))}</div>
    ${imgPicker('pt', p.img, p.gthumb || '')}
    ${filesBox('pt', p.files, p.id)}
    <div class="field"><label>Filamentos por unidade (até ${MAXF})</label>${filEditor('pt', filsOf(p), 'mat')}<span class="hint">Peças multicor ou multimaterial: um filamento por cor/material, com as gramas de cada um.</span></div>
    <div class="row">${hmInputs('pt', p.hours)}${F('pt-labor', 'Mão de obra por unidade (min)', inp('pt-labor', Math.round((p.laborH || 0) * 60), 'number', 'min="0" step="1"'))}</div>
    <div class="purge-box" id="pt-purge-w"><div class="row">${F('pt-chg', 'Trocas de cor por unidade', inp('pt-chg', p.changes || 0, 'number', 'min="0" step="1"'))}${F('pt-pg', 'Purga por troca (g)', inp('pt-pg', p.purgeG ?? s.purgeG, 'number', 'min="0" step="0.1"'))}<div class="field"><label>Desperdício por unidade</label><div class="pay-ent" id="pt-purge"></div></div></div>
      <span class="hint">Filamento deitado fora em cada troca de cor (purga e torre). Se os gramas vieram do G-code do slicer, a purga já está incluída: deixe 0 trocas.</span></div>
    <div class="field"><label>Passos de acabamento (opcional)</label>${stepsEditor('pt', p.steps)}<span class="hint">Ex.: remover suportes, lixar, pintar. O tempo entra no custo da mão de obra e os passos são assinalados na encomenda.</span></div>
    <div class="field"><label>Materiais do stock por unidade</label>${stockEditor('pt', p.mats)}<span class="hint">Ex.: ímanes, parafusos, insertos. Entram no custo do orçamento e são descontados do stock quando regista a impressão.</span></div>
    ${modelBox('pt', p.model || {})}
    ${printBox('pt', p.print || {}, p.src || {})}
    ${F('pt-notes', 'Notas', `<textarea id="pt-notes" placeholder="ex.: Imprimir deitada, com suportes">${esc(p.notes)}</textarea>`)}
    <div class="price-box"><div class="row">${F('pt-sell', 'Preço de venda por unidade (€, com IVA)', inp('pt-sell', p.price ?? '', 'number', 'min="0" step="0.01"'))}${F('pt-vat', 'Taxa de IVA (%)', inp('pt-vat', vatOf(p), 'number', 'min="0" max="100" step="1" style="max-width:110px"'))}<div class="field"><label>&nbsp;</label><button type="button" class="btn" data-act="pt-sugg">Usar o preço sugerido</button></div></div>
      <p class="muted" style="margin:0" id="pt-calc"></p></div>`,
  {input: () => { filsUpdated('pt'); const n = readPart(); $('#pt-purge-w').hidden = readFils('pt').filter(f => f.mat).length < 2 && !n.changes; $('#pt-purge').textContent = `${num(purgeOf(n), 1)} g`;
    const c = partCalc(n), pr = n.price;
    $('#pt-sell').placeholder = `Sugestão: ${num(c.price, 2)}`;
    $('#pt-calc').innerHTML = `Custo por unidade: <b class="num">${eur(c.cost)}</b> · preço sugerido com a margem de ${num(s.margin)}% e IVA de ${num(c.rate)}%: <b class="num">${eur(c.price)}</b>${pr != null ? (pf => ` · o seu preço sem IVA é <b class="num">${eur(pr / (1 + c.rate / 100))}</b> e o lucro é <b class="num ${pf < 0 ? 'neg-txt' : ''}">${eur(pf)}</b>${pr > 0 ? ` (${num(pf / (pr / (1 + c.rate / 100)) * 100, 1)}% do preço sem IVA)` : ''}`)(profitOf(pr, c.cost, c.rate)) : ''}. No orçamento entra o preço de venda; só o desconto o altera.`; },
   handler: async () => {
    const n = readPart(); { const m = readModel('pt'), pr = readPrint('pt'); if (m) n.model = m; if (pr) n.print = pr; }
    if (!n.name){ toast('Indique o nome da peça.'); return; }
    n.img = IMGV.pt || ''; n.thumb = n.img || n.gthumb || ''; n.files = await filesCommit('pt', p.files);
    if (n.price == null){ n.price = r2(partCalc(n).price); toast(`Sem preço indicado: ficou o sugerido, ${eur(n.price)}.`); }
    await put('parts', n); closeDlg(); toast(isNew ? 'Peça criada.' : 'Peça atualizada.');
    if (opts.after) opts.after(n);
  }});
  partForm.read = () => readPart();
  function readPart(){ return withFils({...p, name:val('pt-name').trim(), ref:val('pt-ref').trim(), clientId:val('pt-client'), hours:readHM('pt'), laborH:r2(numv('pt-labor') / 60), changes:Math.max(0, Math.round(numv('pt-chg'))), purgeG:r2(numv('pt-pg')), mats:readStock('pt'), steps:readSteps('pt'), price:val('pt-sell') === '' ? null : r2(numv('pt-sell')), vatRate:val('pt-vat') === '' ? +s.vat : Math.max(0, numv('pt-vat')), notes:val('pt-notes').trim()}, readFils('pt').filter(f => f.mat)); }
  onGcode = r => {
    if (!val('pt-name').trim() || $('#pt-name').dataset.fromGcode){ $('#pt-name').value = r.name; $('#pt-name').dataset.fromGcode = '1'; }
    if (r.fils && r.fils.length) setFils('pt', gcodeFils(r, 'mat'));
    if (r.hours) setHM('pt', r.hours);
    p.src = {file:r.file, slicer:r.slicer, type:r.type, layer:r.layer, nozzle:r.nozzle, estimated:r.estimated}; p.gthumb = r.thumb || ''; imgPicker.fb.pt = p.gthumb; imgRefresh('pt');
    const box = $('#pt-src'); box.innerHTML = srcBox(); box.hidden = false;
  };
}
function artigoForm(p, opts = {}){
  const isNew = !p || !!opts.asNew, s = settings();
  p = p ? cp(p) : {id:uid(), kind:'artigo', name:'', ref:'', clientId:opts.clientId || '', comps:[], mats:[], steps:[], costs:[], fixedPrice:null, notes:'', thumb:''};
  const pieces = S.parts.filter(x => !isArt(x)).sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  const compRow = (c = {}) => { const r = c.id || uid(); return `<div class="srow comp-row" data-r="${r}">${F(`ar-cp-${r}`, 'Peça impressa', sel(`ar-cp-${r}`, [['', '— Peça do catálogo —']].concat(pieces.map(x => [x.id, `${x.name}${x.ref ? ' · ' + x.ref : ''} (${num(sumG(filsOf(x)), 1)} g · ${hm(x.hours)})`])), c.partId || ''))}${F(`ar-cq-${r}`, 'Qtd. por artigo', inp(`ar-cq-${r}`, c.qty ?? 1, 'number', 'min="1" step="1"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover peça">✕</button></div>`; };
  const costRow = (c = {}) => { const r = uid(); return `<div class="srow cost-row" data-r="${r}">${F(`ar-kd-${r}`, 'Descrição', inp(`ar-kd-${r}`, c.desc || '', 'text', 'placeholder="ex.: Abajur de tecido"'))}${F(`ar-ke-${r}`, 'Valor (€)', inp(`ar-ke-${r}`, c.eur ?? 0, 'number', 'min="0" step="0.01"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover custo">✕</button></div>`; };
  const varRow = (v = {}) => { const r = v.id || uid(); return `<div class="srow var-row" data-r="${r}">${F(`ar-vn-${r}`, 'Variante', inp(`ar-vn-${r}`, v.name || '', 'text', 'placeholder="ex.: Vermelho e branco"'))}${F(`ar-vo-${r}`, 'Cores das peças (para quem imprime)', inp(`ar-vo-${r}`, v.note || '', 'text', 'placeholder="ex.: corpo vermelho, barba branca"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover variante">✕</button></div>`; };
  artigoForm.compRow = compRow; artigoForm.costRow = costRow; artigoForm.varRow = varRow;
  const fixed = p.fixedPrice != null && p.fixedPrice !== '';
  openDlg(isNew ? 'Novo artigo composto' : 'Editar artigo', `
    <p class="muted" style="margin:0">Um artigo junta peças impressas do catálogo, materiais do stock (colas, tintas, iluminação…) e passos de acabamento ou montagem. Ao cliente aparece só o artigo.</p>
    <div class="row">${F('ar-name', 'Nome do artigo', inp('ar-name', p.name, 'text', 'placeholder="ex.: Candeeiro de mesa"'))}${F('ar-ref', 'Referência', inp('ar-ref', p.ref, 'text', 'placeholder="opcional"'))}${F('ar-client', 'Cliente', sel('ar-client', clientOpts([['', 'Geral (todos os clientes)']]), p.clientId))}</div>
    <div class="field"><label>Peças impressas por artigo</label><div class="items" id="ar-comps">${(p.comps || []).map(compRow).join('')}</div><div class="srow-add">${pieces.length ? '<button type="button" class="btn sm" data-act="add-comp">Adicionar peça</button>' : '<span class="muted">Crie primeiro as peças no catálogo (Nova peça ou Importar G-code).</span>'}</div></div>
    <div class="field"><label>Materiais e consumíveis do stock por artigo</label>${stockEditor('ar', p.mats)}<span class="hint">Colas, tintas, iluminação, parafusos… na unidade do stock (ml, g, un.). Saem do stock quando a montagem fica concluída.</span></div>
    <div class="field"><label>Passos de acabamento e montagem</label>${stepsEditor('ar', p.steps)}<span class="hint">Cada passo é assinalado na encomenda e o tempo entra no custo. Sem passos, a encomenda pede só "Montagem".</span></div>
    <div class="field"><label>Outros custos por artigo</label><div class="items" id="ar-costs">${(p.costs || []).map(costRow).join('')}</div><div class="srow-add"><button type="button" class="btn sm" data-act="add-cost">Adicionar custo</button></div><span class="hint">O que não controla em stock, ex.: uma peça comprada de propósito.</span></div>
    <div class="field"><label>Variantes de cor</label><div class="items" id="ar-vars">${variantsOf(p).map(varRow).join('')}</div><div class="srow-add"><button type="button" class="btn sm" data-act="add-var">Adicionar variante</button></div><span class="hint">O mesmo artigo em cores diferentes (mesmo preço). Escolhe-se no orçamento e na venda rápida; o stock conta cada variante à parte.</span></div>
    <div class="row">${F('ar-min', 'Stock mínimo de artigos prontos', inp('ar-min', p.minStock || '', 'number', 'min="0" step="1" placeholder="sem mínimo"'))}${F('ar-to', 'Repor até', inp('ar-to', p.restockTo || '', 'number', 'min="0" step="1" placeholder="o dobro do mínimo"'))}</div>
    <div class="row"><div class="field"><label for="ar-pmode">Preço de venda</label>${sel('ar-pmode', [['calc', 'Calculado (custo + margem)'], ['fixed', 'Preço fixo']], fixed ? 'fixed' : 'calc')}</div><div class="field" id="ar-fixed-w"><label for="ar-fixed">Preço fixo por artigo (€, com IVA)</label>${inp('ar-fixed', fixed ? p.fixedPrice : '', 'number', 'min="0" step="0.01"')}</div>${F('ar-vat', 'Taxa de IVA (%)', inp('ar-vat', vatOf(p), 'number', 'min="0" max="100" step="1"'))}</div>
    <div class="sum art-sum" id="ar-sum"></div>
    ${imgPicker('ar', p.img, ((p.comps || []).map(c => S.parts.find(x => x.id === c.partId)).find(x => x && x.thumb) || {}).thumb || '')}
    ${filesBox('ar', p.files, p.id)}
    ${modelBox('ar', p.model || {})}
    ${(ls => ls.bad.length ? `<p class="badbox" style="margin:0">Atenção: ${ls.bad.map(x => esc(x.name)).join(', ')} ${ls.bad.length === 1 ? 'tem' : 'têm'} licença não comercial. Para vender este artigo precisa de autorização do autor ou de uma licença comercial.</p>` : ls.attrib.length ? `<p class="hint" style="margin:0">Licença com atribuição: indique o autor (${ls.attrib.map(x => esc((x.model || {}).author || x.name)).join(', ')}) na descrição ou etiqueta.</p>` : '')(licenseState(p))}
    ${F('ar-notes', 'Notas', `<textarea id="ar-notes" placeholder="ex.: Colar a base antes de pintar">${esc(p.notes || '')}</textarea>`)}`,
  {wide:true, input: () => {
    $('#ar-fixed-w').hidden = val('ar-pmode') !== 'fixed';
    const n = read(), e = expandArt(n), t = artTotals(e), L = (l, v, cls = '') => `<div class="l ${cls}"><span>${l}</span><span>${v}</span></div>`;
    const c = calcQuote({priceRef:'lib', vatMode:'incl', printerId:(S.printers[0] || {}).id, failure:s.failure, margin:s.margin, laborRate:s.labor, items:[{...e, qty:1, disc:0}]}), l = c.lines[0], ex = l.unitPrice / (1 + l.vatRate / 100), pf = ex - l.unitCost;
    const print = l.material + l.purge + l.energy + l.machine + l.failure + e.comps.reduce((a, x) => a + stockCostOf(x.mats) * x.qty, 0);
    const smin = stepsMin(e) + e.comps.reduce((a, x) => a + (stepsMin(x) + (+x.laborH || 0) * 60) * x.qty, 0);
    $('#ar-sum').innerHTML = `<div class="eyebrow">Por artigo (margens das Definições)</div>
      ${L(`Peças impressas (${e.comps.reduce((a, x) => a + x.qty, 0)} · ${num(t.g, 1)} g · ${hm(t.h)})`, eur(print))}${L('Materiais do stock', eur(stockCostOf(e.mats)))}${L(`Mão de obra (${smin} min)`, eur(l.labor))}${costsOf(e) ? L('Outros custos', eur(costsOf(e))) : ''}
      ${L('<b>Custo</b>', `<b>${eur(l.unitCost)}</b>`, 'tot')}${L(hasFixed(e) ? 'Preço fixo, com IVA' : `Preço com IVA (margem ${num(s.margin)}%)`, `<b>${eur(l.unitPrice)}</b>`)}${L(`Sem IVA (IVA ${num(l.vatRate)}%: ${eur(l.unitPrice - ex)})`, eur(ex), 'sub')}${L('Lucro por artigo', `${eur(pf)}${ex > 0 ? ` (${num(pf / ex * 100, 1)}% do preço sem IVA)` : ''}`, pf < 0 ? 'neg' : '')}`;
  },
  handler: async () => {
    const n = read();
    if (!n.name){ toast('Indique o nome do artigo.'); return; }
    if (!n.comps.length && !n.mats.length){ toast('Junte pelo menos uma peça impressa ou um material.'); return; }
    if (n.comps.some(c => c.partId === n.id)){ toast('Um artigo não pode conter-se a si próprio.'); return; }
    const first = n.comps.map(c => S.parts.find(x => x.id === c.partId)).find(x => x && x.thumb); n.img = IMGV.ar || ''; n.thumb = n.img || (first ? first.thumb : ''); n.files = await filesCommit('ar', p.files);
    if (hasFixed(n)) n.costRef = r2(partCalc({...expandArt(n), fixedPrice:null}).cost);
    { const m = readModel('ar'); if (m) n.model = m; }
    await put('parts', n); closeDlg(); toast(isNew ? 'Artigo criado.' : 'Artigo atualizado.');
    if (opts.after) opts.after(n);
  }});
  function read(){
    return {...p, kind:'artigo', name:val('ar-name').trim(), ref:val('ar-ref').trim(), clientId:val('ar-client'),
      comps:[...document.querySelectorAll('#ar-comps .comp-row')].map(r => ({id:r.dataset.r, partId:val('ar-cp-' + r.dataset.r), qty:Math.max(1, Math.round(numv('ar-cq-' + r.dataset.r)))})).filter(c => c.partId),
      mats:readStock('ar'), steps:readSteps('ar'),
      costs:[...document.querySelectorAll('#ar-costs .cost-row')].map(r => ({desc:val('ar-kd-' + r.dataset.r).trim(), eur:r2(numv('ar-ke-' + r.dataset.r))})).filter(c => c.desc || c.eur),
      fixedPrice:val('ar-pmode') === 'fixed' && val('ar-fixed') !== '' ? r2(numv('ar-fixed')) : null, vatRate:val('ar-vat') === '' ? +s.vat : Math.max(0, numv('ar-vat')), notes:val('ar-notes').trim(),
      variants:[...document.querySelectorAll('#ar-vars .var-row')].map(r => ({id:r.dataset.r, name:val('ar-vn-' + r.dataset.r).trim(), note:val('ar-vo-' + r.dataset.r).trim(), ...((p.variants || []).find(x => x.id === r.dataset.r && x.code) ? {code:(p.variants || []).find(x => x.id === r.dataset.r).code} : {})})).filter(v => v.name),
      minStock:Math.max(0, Math.round(numv('ar-min'))) || 0, restockTo:Math.max(0, Math.round(numv('ar-to'))) || 0};
  }
}
function partFromGcode(r, clientId){
  const p = withFils({id:uid(), name:r.name, ref:'', clientId:clientId || '', hours:r.hours, laborH:0, notes:'',
    src:{file:r.file, slicer:r.slicer, type:r.type, layer:r.layer, nozzle:r.nozzle, estimated:r.estimated}, thumb:r.thumb || ''}, gcodeFils(r, 'mat'));
  p.price = r2(partCalc(p).price);
  return p;
}
function importPartsDlg(){
  openDlg('Importar peças de G-code', `<p style="margin:0">Cada ficheiro (ou cada placa de um .gcode.3mf) é guardado como uma peça nova no catálogo. Depois pode editá-las para acertar o nome, o cliente e a mão de obra.</p>
    <div class="row">${F('imp-client', 'Associar ao cliente', sel('imp-client', clientOpts([['', 'Geral (todos os clientes)']]), ''))}</div>
    ${dropZone(true, 'Ficheiros .gcode ou .gcode.3mf do PrusaSlicer, OrcaSlicer, Bambu Studio, Cura ou Simplify3D.')}`,
  {submit:''});
  onGcode = async r => { try{ await put('parts', partFromGcode(r, val('imp-client'))); }catch(e){} };
}

/* ---------- orçamentos ---------- */
const clientName = o => (S.clients.find(c => c.id === o.clientId) || {}).name || o.client || '';
function quoteForm(q, opts = {}){
  const s = settings(), isNew = !q;
  q = q ? cp(q) : {id:uid(), priceRef:'lib', number:nextQuoteNumber(), clientId:opts.clientId || '', client:'', date:today(), validity:15, deliveryDays:s.delivery, status:'rascunho', printerId:(S.printers[0] || {}).id || '', items:[], laborRate:s.labor, laborH:0, extras:0, shipping:0, urgPct:0, failure:s.failure, margin:s.margin, vat:true, vatMode:'incl', notes:'', ...(opts.corp ? {corp:{on:true, text:opts.corpText || '', tiers:parseTiers('25, 50:5, 100:10')}} : {})};
  if (q.laborRate == null || q.laborRate === '') q.laborRate = s.labor;
  // cópia fixa de cada peça no orçamento (para o valor não mudar sozinho se a peça for alterada)
  (q.items || []).forEach(it => { const pp = it.partId && S.parts.find(x => x.id === it.partId); if (pp) it.thumb = pp.thumb || ''; });
  const snap = {}; (q.items || []).forEach(it => { snap[it.id] = cp(it); });
  quoteForm.snap = snap;
  const mo = matOptions();
  const ensureOpt = code => { if (code && !mo.some(o => o[0] === code)) mo.push([code, matLabel(code)]); };
  (q.items || []).forEach(it => filsOf(it).forEach(f => ensureOpt(f.mat)));
  const gramsSig = x => filsOf(x).map(f => r2(f.grams)).join('|');
  const artSig = x => JSON.stringify([x.desc, (x.comps || []).map(c => [c.partId, c.qty, gramsSig(c), +c.hours, +(c.laborH || 0), c.mats || [], c.steps || []]), x.mats || [], x.steps || [], x.costs || [], x.fixedPrice ?? null]);
  const isStale = it => { const p = it.partId && S.parts.find(x => x.id === it.partId); if (p && isArt(it)) return artSig(expandArt(p)) !== artSig(it); return p && (p.name !== it.desc || gramsSig(p) !== gramsSig(it) || +p.hours !== +it.hours || +(p.laborH || 0) !== +(it.laborH || 0) || +(p.changes || 0) !== +(it.changes || 0) || JSON.stringify(p.mats || []) !== JSON.stringify(it.mats || []) || JSON.stringify(p.steps || []) !== JSON.stringify(it.steps || []) || (p.price ?? null) !== (it.price ?? null)); };
  const optsHtml = (v) => mo.map(([k, l]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const itemFils = it => { const fl = filsOf(it); return `<div class="field qi-mat${fl.length > 1 ? ' multi' : ''}"><label>${fl.length > 1 ? `Filamentos (${fl.length})` : 'Filamento'}</label><div class="qi-fils">${fl.map((f, k) => `<div class="qf">${swatch(matHex(f.mat) || f.hex)}<select id="i-m-${it.id}-${k}" aria-label="Filamento ${k + 1}">${optsHtml(f.mat)}</select>${fl.length > 1 ? `<span class="num muted">${num(f.grams, 1)} g</span>` : ''}</div>`).join('')}</div></div>`; };
  const artRow = it => { const t = artTotals(it), sm = stepsMin(it) + (it.comps || []).reduce((a, c) => a + stepsMin(c) * c.qty, 0); return `<div class="qitem art" data-id="${it.id}">
    <div class="qi-name">${thumbImg(it.thumb)}<div><b>${esc(it.desc || 'Artigo')}</b> <span class="pill info">Artigo</span>${it.ref ? ` <span class="muted mono">${esc(it.ref)}</span>` : ''}<small>${esc(compsText(it))} · ${num(t.g, 1)} g · ${hm(t.h)} de impressão${sm ? ` · ${sm} min de acabamento` : ''}${(it.mats || []).length ? ' · ' + esc(stockText(it.mats)) : ''} por artigo${hasFixed(it) ? ' · preço fixo' : ''}</small>${isStale(it) ? `<button type="button" class="linkbtn" data-act="refresh-item">O artigo foi alterado no catálogo. Atualizar</button>` : ''}</div></div>
    ${(vs => vs.length ? F('i-v-' + it.id, 'Variante', sel('i-v-' + it.id, [['', '—'], ...vs.map(v => [v.id, v.name])], it.variant ? it.variant.id : '')) : '<div class="field qi-mat"></div>')(variantsOf(S.parts.find(x => x.id === it.partId)))}
    ${F('i-q-' + it.id, 'Qtd.', inp('i-q-' + it.id, it.qty || 1, 'number', 'min="1" step="1"'))}
    ${F('i-x-' + it.id, 'Desc. %', inp('i-x-' + it.id, it.disc || 0, 'number', 'min="0" max="100" step="0.5"'))}
    <div class="qi-price"><span class="u"></span><b class="t"></b></div>
    <button type="button" class="btn ghost" data-act="rm-row" aria-label="Remover artigo">✕</button></div>`; };
  const itemRow = it => isArt(it) ? artRow(it) : `<div class="qitem" data-id="${it.id}">
    <div class="qi-name">${thumbImg(it.thumb)}<div><b>${esc(it.desc || 'Peça')}</b>${it.ref ? ` <span class="muted mono">${esc(it.ref)}</span>` : ''}<small>${num(it.grams, 1)} g · ${hm(it.hours)}${it.laborH ? ` · ${num(it.laborH * 60)} min mão de obra` : ''} por unidade${hasFixed(it) ? ` · <b>preço da peça ${eur(it.price)}</b>` : ''}${purgeOf(it) ? ` · purga ${num(purgeOf(it), 1)} g` : ''}${(it.mats || []).length ? ' · ' + esc(stockText(it.mats)) : ''}${it.partId ? '' : ' · sem ficha no catálogo'}</small>${isStale(it) ? `<button type="button" class="linkbtn" data-act="refresh-item">A peça foi alterada no catálogo. Atualizar</button>` : ''}</div></div>
    ${itemFils(it)}
    ${F('i-q-' + it.id, 'Qtd.', inp('i-q-' + it.id, it.qty || 1, 'number', 'min="1" step="1"'))}
    ${F('i-x-' + it.id, 'Desc. %', inp('i-x-' + it.id, it.disc || 0, 'number', 'min="0" max="100" step="0.5"'))}
    <div class="qi-price"><span class="u"></span><b class="t"></b></div>
    <button type="button" class="btn ghost" data-act="rm-row" aria-label="Remover peça">✕</button></div>`;
  // filamentos da peça; os genéricos passam para a bobine mais parecida (material e cor) com stock
  const partFils = (p, qty) => filsOf(p).map(f => { if (f.mat && f.mat.startsWith('m:')){ const lib = (libFind(f.mat.slice(2)) || {}).id || f.mat.slice(2); const sp = bestSpool(matType(f.mat), f.hex, f.grams * qty, lib); if (sp) return {mat:'s:' + sp.id, grams:f.grams, hex:f.hex, lib}; return {mat:f.mat, grams:f.grams, hex:f.hex, lib}; } return {mat:f.mat, grams:f.grams, hex:f.hex}; });
  const itemFromPart = (p, qty = 1) => isArt(p) ? {...expandArt(p, partFils, qty), id:uid(), qty, disc:0} : withFils({id:uid(), partId:p.id, desc:p.name, ref:p.ref || '', hours:+p.hours || 0, laborH:+p.laborH || 0, changes:+p.changes || 0, purgeG:p.purgeG ?? null, mats:cp(p.mats || []), steps:cp(p.steps || []), price:p.price ?? null, vatRate:p.vatRate ?? null, thumb:p.thumb || '', qty, disc:0}, partFils(p, qty));
  const addItem = it => { filsOf(it).forEach(f => ensureOpt(f.mat)); snap[it.id] = it; const w = document.createElement('div'); w.innerHTML = itemRow(it); $('#q-items').append(w.firstElementChild); $('#q-empty').hidden = true; };
  quoteForm.addPart = (pid, qty) => { const p = S.parts.find(x => x.id === pid); if (p){ const it = itemFromPart(p, qty), d = resaleDisc(val('q-client')); if (d && !it.disc) it.disc = d; addItem(it); onInput && onInput(); } };
  quoteForm.refreshItem = id => {
    const old = snap[id], p = old && S.parts.find(x => x.id === old.partId); if (!p) return;
    const qty = numv('i-q-' + id) || 1;
    const n = isArt(p) ? {...itemFromPart(p, qty), id, disc:numv('i-x-' + id)} : withFils({...old, desc:p.name, ref:p.ref || '', hours:+p.hours || 0, laborH:+p.laborH || 0, changes:+p.changes || 0, purgeG:p.purgeG ?? null, mats:cp(p.mats || []), steps:cp(p.steps || []), price:p.price ?? null, thumb:p.thumb || '', qty, disc:numv('i-x-' + id)}, partFils(p, qty));
    filsOf(n).forEach(f => ensureOpt(f.mat)); snap[id] = n; const row = document.querySelector(`.qitem[data-id="${id}"]`); const w = document.createElement('div'); w.innerHTML = itemRow(n); row.replaceWith(w.firstElementChild); onInput && onInput();
  };
  const partOpts = cid => {
    const arts = S.parts.filter(isArt);
    if (!arts.length) return '<option value="">Ainda não há artigos — crie-os em Peças → Novo artigo composto</option>';
    const mine = arts.filter(p => cid && p.clientId === cid), gen = arts.filter(p => !p.clientId), other = arts.filter(p => p.clientId && p.clientId !== cid);
    const o = list => list.sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(p => isArt(p) ? `<option value="${p.id}">${esc(p.name)}${p.ref ? ' · ' + esc(p.ref) : ''} — artigo · ${(p.comps || []).reduce((a, c) => a + (+c.qty || 0), 0)} peças</option>` : `<option value="${p.id}">${esc(p.name)}${p.ref ? ' · ' + esc(p.ref) : ''} — ${filsOf(p).length > 1 ? filsOf(p).length + ' filamentos · ' : ''}${num(sumG(filsOf(p)), 1)} g · ${hm(p.hours)}</option>`).join('');
    return `<option value="">Escolher artigo do catálogo…</option>${mine.length ? `<optgroup label="Deste cliente">${o(mine)}</optgroup>` : ''}${gen.length ? `<optgroup label="Gerais">${o(gen)}</optgroup>` : ''}${other.length ? `<optgroup label="De outros clientes">${o(other)}</optgroup>` : ''}`;
  };
  quoteForm.partOpts = partOpts;
  const read = () => {
    const cid = val('q-client');
    return {...q, number:val('q-number').trim(), clientId:cid === '__new' || cid === '__legacy' ? '' : cid, client:cid === '__new' ? val('qc-name').trim() : cid === '__legacy' ? q.client : clientName({clientId:cid}), date:val('q-date'), validity:numv('q-validity'), deliveryDays:Math.round(numv('q-delivery')), payAdj:Math.min(100, Math.max(0, numv('q-adj'))), status:val('q-status'), printerId:val('q-printer'),
      laborRate:numv('q-rate'), laborH:numv('q-labor'), extras:numv('q-extras'), shipping:Math.max(0, numv('q-ship')), urgPct:Math.max(0, numv('q-urg')), failure:numv('q-failure'), margin:numv('q-margin'), vat:q.vatMode === 'incl' ? true : $('#q-vat').checked, corp:readCorp() || q.corp, notes:val('q-notes').trim(),
      items:[...document.querySelectorAll('#q-items .qitem')].map(r => { const id = r.dataset.id; if (isArt(snap[id])){ const vid = val('i-v-' + id), v = vid && variantsOf(S.parts.find(x => x.id === snap[id].partId)).find(x => x.id === vid); const o = {...snap[id], id, qty:Math.max(1, Math.round(numv('i-q-' + id))), disc:Math.min(100, Math.max(0, numv('i-x-' + id)))}; if (v) o.variant = {id:v.id, name:v.name, note:v.note || ''}; else if ($('#i-v-' + id)) delete o.variant; return o; } const fl = filsOf(snap[id]).map((f, k) => { const m = val(`i-m-${id}-${k}`) || f.mat; return {mat:m, grams:f.grams, hex:f.hex, ...(f.lib ? {lib:f.lib} : {})}; }); return withFils({...snap[id], id, qty:Math.max(1, Math.round(numv('i-q-' + id))), disc:Math.min(100, Math.max(0, numv('i-x-' + id)))}, fl); })};
  };
  quoteForm.read = read;
  quoteForm.save = () => onSubmit && onSubmit();
  let lastClient = q.clientId;
  openDlg(isNew ? 'Novo orçamento' : `Orçamento ${q.number}`, `<div class="q-grid"><div style="display:flex;flex-direction:column;gap:14px;min-width:0">
      <div class="row">${F('q-number', 'Número', inp('q-number', q.number))}${F('q-date', 'Data', inp('q-date', q.date, 'date'))}${F('q-validity', 'Validade (dias)', inp('q-validity', q.validity, 'number', 'min="1"'))}${F('q-delivery', 'Prazo de entrega (dias úteis)', inp('q-delivery', q.deliveryDays ?? s.delivery, 'number', 'min="0" step="1"') + '<span class="hint" id="q-delivery-h"></span>')}${F('q-status', 'Estado', sel('q-status', Object.entries(QSTATUS).map(([k, [l]]) => [k, l]), q.status))}</div>
      <div class="row">${F('q-client', 'Cliente', sel('q-client', clientOpts([['', 'Sem cliente']]).concat(q.clientId || !q.client ? [] : [['__legacy', q.client + ' (sem ficha)']]).concat([['__new', '+ Novo cliente…']]), q.clientId || (q.client ? '__legacy' : '')))}${F('q-printer', 'Impressora', sel('q-printer', S.printers.map(p => [p.id, p.name]).concat(S.printers.length ? [] : [['', 'Sem impressora']]), q.printerId))}</div>
      <div class="eta" id="q-eta" hidden></div>
      <div class="newclient" id="q-newclient" hidden><div class="row">${F('qc-name', 'Nome do novo cliente', inp('qc-name'))}${F('qc-nif', 'NIF', inp('qc-nif'))}${F('qc-email', 'Email', inp('qc-email', '', 'email'))}${F('qc-phone', 'Telefone', inp('qc-phone', '', 'tel'))}</div><span class="hint muted">O cliente é guardado na base de dados quando gravar o orçamento.</span></div>
      <h3>Artigos</h3>
      <div class="addpart"><select id="q-addpart" aria-label="Artigo do catálogo">${partOpts(q.clientId)}</select><input id="q-addqty" type="number" min="1" step="1" value="1" aria-label="Quantidade" style="width:76px"><button type="button" class="btn" data-act="add-part">Adicionar</button></div>
      <p class="hint muted" style="margin:0">No orçamento só entram artigos compostos. As peças que os formam aparecem ao planear a produção. Para vender uma peça sozinha, use "Criar artigo" na lista de peças.</p>
      <div class="items" id="q-items">${(q.items || []).map(itemRow).join('')}</div>
      <div class="empty" id="q-empty" ${(q.items || []).length ? 'hidden' : ''}>Escolha artigos do catálogo para montar o orçamento.</div>
      <div class="row">${F('q-rate', 'Mão de obra (€/hora)', inp('q-rate', q.laborRate, 'number', 'min="0" step="0.5"'))}${F('q-labor', 'Mão de obra adicional (h)', inp('q-labor', q.laborH || 0, 'number', 'min="0" step="0.25"'))}${F('q-extras', q.vatMode === 'incl' ? 'Extras (€, com IVA)' : 'Extras (€)', inp('q-extras', q.extras, 'number', 'min="0" step="0.01"'))}</div>
      <div class="row">${F('q-failure', 'Margem p/ falhas (%)', inp('q-failure', q.failure, 'number', 'min="0" step="1"'))}${F('q-margin', 'Margem de lucro (%)', inp('q-margin', q.margin, 'number', 'min="0" step="1"'))}</div>
      <p class="hint muted" style="margin:-4px 0 0">As margens só se aplicam às peças sem preço definido e à mão de obra adicional. As peças com preço no catálogo entram com esse preço (só o desconto o altera).</p>
      <div class="row">${F('q-ship', 'Portes de envio (€, com IVA)<span class="hint" id="q-ship-h"></span>', inp('q-ship', q.shipping || 0, 'number', 'min="0" step="0.01"'))}${F('q-urg', 'Taxa de urgência (%)', inp('q-urg', q.urgPct || 0, 'number', 'min="0" step="1"'))}</div>
      ${corpBox(q)}
      <p class="hint muted" style="margin:-4px 0 0">Os portes e a urgência aparecem ao cliente como linhas próprias. A urgência é uma percentagem sobre os artigos (depois dos descontos).</p>
      ${q.vatMode === 'incl' ? `<p class="hint" style="margin:0">Preços com IVA incluído (taxa de cada artigo; por omissão ${num(s.vat)}%).</p>` : `<label class="check"><input type="checkbox" id="q-vat" ${q.vat ? 'checked' : ''}> Incluir IVA (${num(s.vat)}%) <small class="muted">— orçamento antigo, com preços sem IVA</small></label>`}
      <div class="pay-box"><div class="row">${F('q-adj', 'Pagamento na adjudicação (%)', inp('q-adj', q.payAdj ?? s.payAdj, 'number', 'min="0" max="100" step="1"'))}<div class="field"><label>Na entrega</label><div class="pay-ent" id="q-ent"></div></div></div>
        <div class="chips">${[[50, '50 / 50'], [30, '30 / 70'], [100, 'Tudo na adjudicação'], [0, 'Tudo na entrega']].map(([v, l]) => `<button type="button" class="chip" data-act="pay-preset" data-v="${v}">${l}</button>`).join('')}</div></div>
      ${F('q-notes', 'Notas para o cliente', `<textarea id="q-notes" placeholder="ex.: Inclui pintura; portes por conta do cliente">${esc(q.notes)}</textarea>`)}
    </div><aside class="sum" id="q-sum"></aside></div>`,
  {wide:true, extra: `<div class="actions">${isNew ? '' : `<button type="button" class="btn danger" data-act="del" data-col="quotes" data-id="${q.id}">Eliminar</button>`}<button type="button" class="btn" data-act="copy-quote">Copiar resumo</button><button type="button" class="btn" data-act="quote-pdf">Gerar PDF</button><button type="button" class="btn" data-act="quote-link">${q.share ? 'Link do cliente' : 'Enviar link ao cliente'}</button>${orderOf(q) ? `<button type="button" class="btn" data-act="edit-order" data-id="${orderOf(q).id}">Ver encomenda ${esc(orderOf(q).number)}</button>` : (q.status === 'recusado' ? '' : `<button type="button" class="btn" data-act="convert-current">Aceite: converter em encomenda</button>`)}</div>`,
   input: () => {
    const cid = val('q-client');
    $('#q-newclient').hidden = cid !== '__new';
    const dd = Math.round(numv('q-delivery')); $('#q-delivery-h').textContent = dd ? `Se aceite hoje: ${fmtDate(addBusinessDays(today(), dd))}` : '';
    if (cid !== lastClient){ lastClient = cid; $('#q-addpart').innerHTML = partOpts(cid === '__new' || cid === '__legacy' ? '' : cid); }
    document.querySelectorAll('#q-items .qf').forEach(qf => { const sw = qf.querySelector('.sw'); if (sw) sw.style.background = matHex(qf.querySelector('select').value) || sw.style.background; });
    const n = read(), c = calcQuote(n), L = (l, v, cls = '') => `<div class="l ${cls}"><span>${l}</span><span>${v}</span></div>`;
    { const sh = shipSuggest(n), h = $('#q-ship-h'); if (h) h.innerHTML = (n.items || []).length ? ` · peso ≈ ${num(sh.g)} g${sh.rate ? ` → ${esc(sh.rate.name)}: <button type="button" class="linkbtn" data-act="use-ship" data-v="${sh.rate.price}">usar ${eur(sh.rate.price)}</button>` : ' (acima do último escalão)'}` : ''; }
    { const key = JSON.stringify((n.items || []).map(it => [it.partId, it.qty])) + n.laborH, box = $('#q-eta');
      if (box && box.dataset.k !== key){ box.dataset.k = key; const e = deliveryEstimate(n);
        box.hidden = !e; if (e) box.innerHTML = `<span><b>Prazo realista: ${e.days} dias úteis</b> (até ${fmtDate(e.date)}). Fila à frente: ${hm(e.queueH)} de impressão; este orçamento: ${hm(e.ownH)}${e.finMin ? ` + ${e.finMin} min de acabamento` : ''}. Impressão pronta a ${fmtDate(e.ready)}.</span><button type="button" class="btn sm" data-act="use-eta" data-v="${e.days}">Usar ${e.days} dias</button>`; } }
    [...document.querySelectorAll('#q-items .qitem')].forEach((r, i) => { const l = c.lines[i]; if (!l) return; r.querySelector('.u').textContent = `${eur(l.unitPrice)} /un.`; r.querySelector('.t').textContent = eur(l.net); r.querySelector('.t').title = l.disc ? `Antes do desconto: ${eur(l.gross)}` : ''; });
    $('#q-empty').hidden = n.items.length > 0;
    $('#q-sum').innerHTML = `<div class="eyebrow">Cálculo</div>${L('Filamento', eur(c.material))}${c.purge ? L(`Purga de cor (${num(c.purgeG)} g)`, eur(c.purge)) : ''}${c.stockMat ? L('Materiais do stock', eur(c.stockMat)) : ''}${c.other ? L('Outros custos dos artigos', eur(c.other)) : ''}${L(`${num(c.grams)} g · ${hm(c.hours)} de máquina`, '', 'sub')}${L('Energia', eur(c.energy))}${L('Desgaste da máquina', eur(c.machine))}${L(`Mão de obra (${eur(c.rate)}/h)`, eur(c.labor))}${L('Margem p/ falhas', eur(c.failure))}${L('Extras', eur(c.extras))}<hr>${L('Custo total', eur(c.cost))}${c.urgency ? L(`Urgência (${num(c.urgPct, 1)}%)`, eur(c.urgency)) : ''}${c.shipping ? L('Portes de envio', eur(c.shipping)) : ''}${L(c.incl ? 'Preço com IVA, antes de descontos' : 'Preço antes de descontos', eur(c.gross))}${c.discount ? L('Descontos', '−' + eur(c.discount), 'disc') : ''}${L('Valor sem IVA', eur(c.net))}${L('Lucro', eur(c.profit), c.profit < 0 ? 'neg' : 'sub')}${Object.keys(c.vatBy).length ? Object.keys(c.vatBy).map(k => L(`IVA (${num(+k)}%)`, eur(c.vatBy[k]))).join('') : L('IVA', eur(0))}<hr>${L(c.incl || n.vat ? 'Total com IVA' : 'Total', eur(c.total), 'total')}${(() => { const ps = paySplit(n, c.total); return `<hr>${ps.pAdj > 0 ? L(`Na adjudicação (${pctTxt(ps.pAdj)})`, eur(ps.adj)) : ''}${ps.pEnt > 0 ? L(`Na entrega (${pctTxt(ps.pEnt)})`, eur(ps.ent)) : ''}`; })()}`;
    { const ps = paySplit(n, c.total); $('#q-ent').textContent = `${pctTxt(ps.pEnt)} · ${eur(ps.ent)}`; document.querySelectorAll('[data-act="pay-preset"]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === ps.pAdj))); }
   },
   handler: async () => {
    const n = read();
    if (!n.number){ toast('Indique o número do orçamento.'); return; }
    if (val('q-client') === '__new'){
      if (!val('qc-name').trim()){ toast('Indique o nome do novo cliente.'); return; }
      const c = {id:uid(), name:val('qc-name').trim(), nif:val('qc-nif').trim(), email:val('qc-email').trim(), phone:val('qc-phone').trim(), address:'', notes:''};
      await put('clients', c); n.clientId = c.id; n.client = c.name;
    }
    if (JSON.stringify(n).length > 200000) n.items.forEach(it => { delete it.thumb; });
    if (n.share && !n.acceptedOnline){ n.share.snap = quoteSnap(n); n.share.orderDraft = orderDraftOf(n); }
    if (n.status === 'enviado' && !n.sentAt) n.sentAt = today();
    await put('quotes', n); closeDlg(); toast('Orçamento guardado.');
    return n;
   }});
  onGcode = async r => {
    const cid = val('q-client'), p = partFromGcode(r, cid && !cid.startsWith('__') ? cid : '');
    try{ await put('parts', p); }catch(e){ return; }
    addItem(itemFromPart(p, 1)); onInput && onInput();
  };
  (opts.partIds || []).forEach(pid => { const p = S.parts.find(x => x.id === pid); if (p) addItem(itemFromPart(p, 1)); });
  onInput && onInput();
}
function quoteText(q){
  const c = calcQuote(q), s = settings(), cl = S.clients.find(x => x.id === q.clientId);
  const lines = [`${isBrand(s) ? 'Serras3D' : s.company} — Orçamento ${q.number}`, `Data: ${fmtDate(q.date)} · Válido por ${q.validity} dias`, +q.deliveryDays ? `Prazo de entrega: ${q.deliveryDays} dias úteis após aceitação` : '',
    clientName(q) ? `Cliente: ${clientName(q)}${cl && cl.nif ? ` (NIF ${cl.nif})` : ''}` : '', '',
    ...(q.items || []).map((it, i) => { const l = c.lines[i]; return `• ${vdesc(it)} — ${it.qty} un. × ${eur(l.unitPrice)}${l.disc ? ` − ${num(it.disc, 1)}% desconto` : ''} = ${eur(l.net)}`; }),
    ...quoteExtras(c).map(x => `• ${x.desc} — ${eur(x.net)}`), '',
    ...quoteTotals(c, q).rows.filter(([k]) => k !== 'Subtotal').map(([k, v]) => `${k}: ${v}`), `${quoteTotals(c, q).label}: ${eur(c.total)}`, payText(paySplit(q, c.total)), q.notes ? '\n' + q.notes : ''];
  return lines.filter((l, i) => l !== '' || (i > 0 && lines[i - 1] !== '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- dados de exemplo (só ao clicar) ---------- */
async function loadSample(){
  const P1 = uid(), P2 = uid(), s1 = uid(), s2 = uid(), s3 = uid(), s4 = uid(), c1 = uid(), c2 = uid(), pa = uid(), pb = uid(), pc = uid();
  const t = (n, i, l, u = 'h', ld = d(0), id = 0) => ({id:uid(), name:n, interval:i, intervalDays:id, unit:u, last:l, lastDate:ld});
  const d = n => { const x = new Date(); x.setDate(x.getDate() - n); return x.toISOString().slice(0, 10); };
  const rows = {
    printers:[{id:P1, name:'P1S nº1 (exemplo)', model:'Bambu Lab P1S', watts:110, price:650, life:6000, hours:842, status:'ativa', tasks:[t('Limpeza da base e bico', 50, 820), t('Lubrificação dos eixos', 200, 610), t('Verificar tensão das correias', 300, 600), t('Troca de bico', 500, 400, 'hd', d(165), 180), t('Limpeza geral e aperto de parafusos', 30, 0, 'd', d(27))]},
      {id:P2, name:'Ender 3 V3 (exemplo)', model:'Creality Ender 3 V3', watts:150, price:300, life:4000, hours:1290, status:'ativa', tasks:[t('Limpeza da base e bico', 50, 1270), t('Lubrificação dos eixos', 200, 1100), t('Verificar tensão das correias', 300, 1000), t('Troca de bico', 500, 1000), t('Trocar sílica da caixa seca', 14, 0, 'd', d(17))]}],
    spools:[{id:s1, material:'PLA', color:'Preto mate (exemplo)', hex:'#232323', brand:'eSun', diameter:'1.75', weight:1000, remaining:640, tare:220, price:19.9, bought:d(20), location:'Caixa seca A'},
      {id:s2, material:'PETG', color:'Azul translúcido (exemplo)', hex:'#2F6FD0', brand:'Prusament', diameter:'1.75', weight:1000, remaining:120, tare:190, price:29.99, bought:d(45), location:'Caixa seca A'},
      {id:s3, material:'PLA', color:'Branco (exemplo)', hex:'#F4F4F2', brand:'Sunlu', diameter:'1.75', weight:1000, remaining:910, tare:160, price:17.5, bought:d(6), location:'Prateleira 2'},
      {id:s4, material:'TPU', color:'Vermelho (exemplo)', hex:'#C8322E', brand:'Polymaker', diameter:'1.75', weight:750, remaining:500, tare:180, price:32, bought:d(60), location:'Caixa seca B'}],
    clients:[{id:c1, name:'Atelier Silva (exemplo)', nif:'', email:'', phone:'', address:'', notes:''}, {id:c2, name:'Loja Ferragens (exemplo)', nif:'', email:'', phone:'', address:'', notes:''}],
    parts:[{id:pa, name:'Engrenagem helicoidal (exemplo)', ref:'ENG-01', clientId:c1, mat:'m:PLA', grams:48, hours:2.3, laborH:0.1, notes:'', src:null, thumb:''},
      {id:pb, name:'Suporte de parede (exemplo)', ref:'SUP-01', clientId:'', mat:'m:PLA', grams:28, hours:1.4, laborH:0.05, notes:'', src:null, thumb:''},
      withFils({id:pc, name:'Porta-chaves bicolor (exemplo)', ref:'PC-02', clientId:'', hours:0.8, laborH:0.05, notes:'Troca de cor com AMS', src:null, thumb:''}, [{mat:'m:PLA', grams:6.5, hex:'#232323'}, {mat:'m:PLA', grams:3.2, hex:'#F4F4F2'}, {mat:'m:PETG', grams:1.1, hex:'#2F6FD0'}])],
    jobs:[{id:uid(), date:d(1), name:'Suportes de parede x4 (exemplo)', clientId:c2, client:'Loja Ferragens (exemplo)', partId:pb, printerId:P1, spoolId:s1, grams:112, hours:5.5, result:'sucesso', reason:'', quoteId:'', notes:''},
      {id:uid(), date:d(3), name:'Caixa eletrónica (exemplo)', clientId:'', client:'', partId:'', printerId:P2, spoolId:s2, grams:86, hours:4.2, result:'falha', reason:'Warping', quoteId:'', notes:'Repetir com brim'}],
    stock:[{id:'stk-cola', name:'Cola em bastão (exemplo)', category:'Consumíveis', unit:'un.', qty:1, min:2, avgCost:3.2, location:'Gaveta 1', notes:''},
      {id:'stk-bico', name:'Bico latão 0,4 mm (exemplo)', category:'Peças e manutenção', unit:'un.', qty:4, min:1, avgCost:2.1, location:'Gaveta 2', notes:''},
      {id:'stk-caixa', name:'Caixa cartão 20×15×10 (exemplo)', category:'Embalagem', unit:'un.', qty:35, min:10, avgCost:0.45, location:'Prateleira 3', notes:''}],
    purchases:[{id:uid(), number:`COMP-${today().slice(0, 4)}-001`, date:d(8), supplier:'3DJake (exemplo)', invoice:'FT 2026/1234', status:'encomendada', receivedDate:'', shipping:4.99, shipSplit:true, notes:'', applied:false,
      lines:[{id:uid(), kind:'bobine', material:'PETG', brand:'Prusament', color:'Laranja', hex:'#F07A1A', weight:1000, diameter:'1.75', qty:2, price:29.99, spoolIds:[]}, {id:uid(), kind:'material', stockId:'stk-cola', name:'Cola em bastão (exemplo)', category:'Consumíveis', unit:'un.', qty:3, price:3.1}]}],
    maint:[{id:uid(), printerId:P1, taskId:'', task:'Limpeza da base e bico', date:d(5), hoursAt:820, cost:0, notes:'Exemplo'}],
    quotes:[{id:uid(), number:`ORC-${today().slice(0, 4)}-001`, clientId:c1, client:'Atelier Silva (exemplo)', date:d(2), validity:15, status:'enviado', printerId:P1, items:[{id:uid(), partId:pa, desc:'Engrenagem helicoidal (exemplo)', ref:'ENG-01', mat:'s:' + s3, grams:48, hours:2.3, laborH:0.1, thumb:'', qty:6, disc:5}], laborRate:15, laborH:0, extras:0, failure:10, margin:40, vat:true, notes:''}]
  };
  for (const [c, list] of Object.entries(rows)) for (const r of list) await put(c, r);
  toast('Dados de exemplo carregados.');
}

/* ---------- stock de artigos prontos (movimentos na coleção fstock) ---------- */
// cada movimento: {id, partId, variantId, variantName, qty (+entrada / −saída), kind: producao|encomenda|venda|ajuste, ref, refId, date, at}
const FKIND = {producao:'Produção', encomenda:'Encomenda', venda:'Venda', ajuste:'Contagem', devolucao:'Devolução'};
const stockQty = (pid, vid = '') => S.fstock.filter(m => m.partId === pid && (m.variantId || '') === (vid || '')).reduce((a, m) => a + (+m.qty || 0), 0);
const stockAny = pid => S.fstock.some(m => m.partId === pid);
async function stockMove(m){ const x = {id:uid(), date:today(), at:new Date().toISOString(), variantId:'', variantName:'', ref:'', refId:'', ...m}; await put('fstock', x); return x; }
// produção para stock = encomenda interna (stock:true, sem cliente nem valor), que usa o planeamento, a produção e as etiquetas
const stockOrders = () => S.orders.filter(o => o.stock && !o.closed);
const inProduction = (pid, vid = '') => stockOrders().reduce((a, o) => a + (o.items || []).filter(it => it.partId === pid && ((it.variant || {}).id || '') === (vid || '')).reduce((b, it) => b + (+it.qty || 0), 0), 0);
// linhas de stock a vigiar: cada artigo (e cada variante) com mínimo, stock ou produção
function stockRows(){
  return S.parts.filter(isArt).sort((a, b) => a.name.localeCompare(b.name, 'pt')).flatMap(p => {
    const vs = variantsOf(p), keys = vs.length ? vs.map(v => ({vid:v.id, vname:v.name, note:v.note})) : [{vid:'', vname:'', note:''}];
    // movimentos de variantes que entretanto foram apagadas continuam a aparecer
    S.fstock.filter(m => m.partId === p.id && (m.variantId || '') && !keys.some(k => k.vid === m.variantId)).forEach(m => { if (!keys.some(k => k.vid === m.variantId)) keys.push({vid:m.variantId, vname:(m.variantName || 'variante') + ' (apagada)', note:''}); });
    if (vs.length && S.fstock.some(m => m.partId === p.id && !m.variantId)) keys.push({vid:'', vname:'sem variante', note:''});
    return keys.map(k => { const q = stockQty(p.id, k.vid), prod = inProduction(p.id, k.vid), min = +p.minStock || 0, to = +p.restockTo || min * 2;
      return {p, ...k, name:p.name + (k.vname ? ' — ' + k.vname : ''), qty:q, prod, min, to, low:min > 0 && q + prod < min, need:Math.max(0, to - q - prod)}; });
  });
}
function stockOrderDlg(pid, vid, qty){
  const arts = S.parts.filter(isArt).sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  if (!arts.length){ toast('Ainda não há artigos.'); return; }
  const vopts = id => { const vs = variantsOf(S.parts.find(x => x.id === id)); return vs.length ? vs.map(v => [v.id, v.name]) : [['', '—']]; };
  pid = pid || arts[0].id;
  openDlg('Produzir para stock', `<p style="margin:0">Cria uma ordem de produção interna (sem cliente nem valor). Planeia-se e imprime-se como uma encomenda; quando estiver pronta, use <b>Dar entrada no stock</b>.</p>
    <div class="row">${F('so-part', 'Artigo', sel('so-part', arts.map(p => [p.id, p.name]), pid))}${F('so-var', 'Variante', sel('so-var', vopts(pid), vid || ''))}${F('so-qty', 'Quantidade', inp('so-qty', qty || 1, 'number', 'min="1" step="1"'))}</div>
    ${F('so-due', 'Pronto até', inp('so-due', addBusinessDays(today(), settings().delivery || 5), 'date'))}<p class="muted" id="so-info" style="margin:0"></p>`,
  {submit:'Criar ordem de produção', input: e => {
    if (e && e.target && e.target.id === 'so-part'){ $('#so-var').innerHTML = vopts(val('so-part')).map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join(''); }
    const v = val('so-var'); $('#so-info').textContent = `Em stock: ${stockQty(val('so-part'), v)} · já em produção: ${inProduction(val('so-part'), v)}`;
  }, handler: async () => {
    const p = S.parts.find(x => x.id === val('so-part')), q = Math.max(1, Math.round(numv('so-qty'))); if (!p) return;
    const v = variantsOf(p).find(x => x.id === val('so-var'));
    const o = await createStockOrder(p, v, q, val('so-due'));
    closeDlg(); toast(`Ordem ${o.number} criada: ${q} × ${p.name}${v ? ' — ' + v.name : ''}.`); orderForm(o);
  }});
}
async function createStockOrder(p, v, qty, due){
  const it = {...expandArt(p), id:uid(), qty, disc:0}; if (v) it.variant = {id:v.id, name:v.name, note:v.note || ''};
  const o = orderFromQuote({id:'', number:'', items:[it], deliveryDays:0, notes:''});
  Object.assign(o, {number:nextNumber(S.orders.filter(x => x.stock), 'PRD'), stock:true, quoteId:'', quoteNumber:'', clientId:'', client:'Stock', due:due || today(), total:0, net:0, plannedProfit:0, payAdj:0, packs:[]});
  await put('orders', o); S.orders.some(x => x.id === o.id) || S.orders.push(o); return o;
}
async function stockIn(o){
  for (const it of (o.items || []).filter(x => x.partId)){
    const n = lineNeed(o, it); if (!n) continue;
    await stockMove({partId:it.partId, variantId:(it.variant || {}).id || '', variantName:(it.variant || {}).name || '', qty:n, kind:'producao', ref:o.number, refId:o.id});
  }
  const n = {...o, closed:'entregue', deliveredAt:today(), stockIn:true}; await put('orders', n); return n;
}
// tirar artigos prontos do stock para uma encomenda de cliente
async function useStock(o, lineId, back){
  o = cp(S.orders.find(x => x.id === o.id) || o); const it = (o.items || []).find(x => x.id === lineId); if (!it) return o;
  const vid = (it.variant || {}).id || '', used = +((o.fromStock || {})[lineId]) || 0;
  if (back){ if (!used) return o; await stockMove({partId:it.partId, variantId:vid, variantName:(it.variant || {}).name || '', qty:used, kind:'devolucao', ref:o.number, refId:o.id}); o.fromStock = {...(o.fromStock || {}), [lineId]:0}; }
  else { const k = Math.min(stockQty(it.partId, vid), lineNeed(o, it)); if (k <= 0){ toast('Não há stock deste artigo.'); return o; }
    await stockMove({partId:it.partId, variantId:vid, variantName:(it.variant || {}).name || '', qty:-k, kind:'encomenda', ref:o.number, refId:o.id}); o.fromStock = {...(o.fromStock || {}), [lineId]:used + k}; }
  await put('orders', o); return o;
}
function stockLinesHtml(o){
  if (o.stock) return '';
  const rows = (o.items || []).filter(it => isArt(it) && it.partId).map(it => { const vid = (it.variant || {}).id || '', used = +((o.fromStock || {})[it.id]) || 0, av = stockQty(it.partId, vid), k = Math.min(av, lineNeed(o, it));
    if (!used && av <= 0) return '';
    return `<li><span class="pill ${used ? 'ok' : 'info'}">${used ? `${used} do stock` : `${av} em stock`}</span><div class="txt">${esc(it.desc)}<small>${it.qty} na encomenda${used ? ` · ${used} já tirados do stock (não se imprimem)` : ''} · ${av} disponíveis</small></div>
      ${k > 0 && !o.closed ? `<button type="button" class="btn sm" data-act="use-stock" data-line="${it.id}">Usar ${k} do stock</button>` : ''}${used && !o.closed ? `<button type="button" class="btn ghost sm" data-act="unuse-stock" data-line="${it.id}">Devolver</button>` : ''}</li>`; }).join('');
  return rows ? `<h3>Artigos prontos em stock</h3><ul class="alerts">${rows}</ul>` : '';
}
function stockAdjustDlg(pid, vid){
  const p = S.parts.find(x => x.id === pid); if (!p) return;
  const v = variantsOf(p).find(x => x.id === vid), cur = stockQty(pid, vid || '');
  const moves = S.fstock.filter(m => m.partId === pid && (m.variantId || '') === (vid || '')).sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, 30);
  openDlg(`Stock · ${p.name}${v ? ' — ' + v.name : ''}`, `<div class="row">${F('sa-qty', 'Quantidade contada', inp('sa-qty', cur, 'number', 'step="1"'))}${F('sa-note', 'Nota', inp('sa-note', '', 'text', 'placeholder="ex.: contagem depois da feira"'))}</div>
    <p class="muted" style="margin:0">Agora: <b>${cur}</b>. Ao guardar, regista a diferença como contagem.</p>
    ${moves.length ? `<h3>Movimentos</h3><ul class="alerts">${moves.map(m => `<li><span class="pill ${m.qty > 0 ? 'ok' : ''}">${m.qty > 0 ? '+' : ''}${m.qty}</span><div class="txt">${esc(FKIND[m.kind] || m.kind)}${m.ref ? ' · ' + esc(m.ref) : ''}<small>${fmtDT(m.at)}${m.note ? ' · ' + esc(m.note) : ''}</small></div></li>`).join('')}</ul>` : ''}`,
  {submit:'Guardar contagem', handler: async () => {
    const d = Math.round(numv('sa-qty')) - cur;
    if (d) await stockMove({partId:pid, variantId:vid || '', variantName:v ? v.name : '', qty:d, kind:'ajuste', note:val('sa-note').trim()});
    closeDlg(); toast(d ? `Stock corrigido (${d > 0 ? '+' : ''}${d}).` : 'Sem alterações.'); render();
  }});
}
function vStock(){
  const rows = stockRows(), low = rows.filter(r => r.low), tot = rows.reduce((a, r) => a + Math.max(0, r.qty), 0);
  const so = stockOrders().map(o => ({o, st:orderState(o)}));
  const show = rows.filter(r => r.qty || r.prod || r.min || st.stockAll);
  return `<div class="page-h"><div><div class="eyebrow">Vendas</div><h1>Artigos prontos</h1><p class="muted">${tot} artigo${tot === 1 ? '' : 's'} em stock${low.length ? ` · <b class="neg-txt">${low.length} abaixo do mínimo</b>` : ''}</p></div><div class="actions"><a class="btn" href="#venda">Venda rápida</a><button class="btn" data-act="price-labels">Etiquetas de preço</button><button class="btn primary" data-act="stock-order">Produzir para stock</button></div></div>
    ${so.length ? `<section class="panel"><div class="panel-h"><h2>Em produção para stock</h2></div><div class="tbl-wrap"><table><thead><tr><th>Ordem</th><th>Artigos</th><th>Pronto até</th><th>Estado</th><th></th></tr></thead><tbody>
      ${so.map(({o, st: t}) => { const [l, c] = OSTATUS[t.status] || ['—', '']; return `<tr class="click" data-act="edit-order" data-id="${o.id}"><td class="mono">${esc(o.number)}</td><td>${(o.items || []).map(i => `${i.qty} × ${esc(i.desc)}`).join(', ')}</td><td>${fmtDate(o.due)}</td><td><span class="pill ${c}">${l}</span> <small class="muted">${t.done}/${t.total} peças</small></td><td class="r">${t.status === 'pronta' ? `<button class="btn sm primary" data-act="stock-in" data-id="${o.id}">Dar entrada no stock</button>` : ''}</td></tr>`; }).join('')}
    </tbody></table></div></section>` : ''}
    <section class="panel"><div class="panel-h"><h2>Stock</h2><div class="chips"><button class="chip" data-act="filter" data-k="stockAll" data-v="${st.stockAll ? '' : '1'}" aria-pressed="${!!st.stockAll}">Mostrar todos os artigos</button></div></div>
    ${show.length ? `<div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Em stock</th><th class="r">Em produção</th><th class="r">Em lojas</th><th class="r">Mínimo</th><th class="r">Preço</th><th></th></tr></thead><tbody>
      ${show.map(r => `<tr><td>${thumbImg(r.p.thumb, 32)} <b>${esc(r.name)}</b>${r.note ? `<br><small class="muted">${esc(r.note)}</small>` : ''}</td><td class="r num ${r.qty < 0 ? 'neg-txt' : ''}"><b>${r.qty}</b></td><td class="r num">${r.prod || '—'}</td><td class="r num">${consignQty(r.p.id, r.vid) || '—'}</td><td class="r num ${r.low ? 'neg-txt' : ''}">${r.min || '—'}</td><td class="r num">${eur(partPrice(r.p))}</td>
        <td class="r nowrap">${r.low ? `<button class="btn sm primary" data-act="restock" data-id="${r.p.id}" data-v="${r.vid}" data-n="${r.need}">Repor ${r.need}</button> ` : `<button class="btn sm" data-act="stock-order" data-id="${r.p.id}" data-v="${r.vid}">Produzir</button> `}<button class="btn ghost sm" data-act="stock-adj" data-id="${r.p.id}" data-v="${r.vid}">Contar / histórico</button></td></tr>`).join('')}
    </tbody></table></div>` : `<div class="empty">Ainda não há artigos em stock. Use <b>Produzir para stock</b>, ou defina um stock mínimo no artigo (Peças → editar artigo).</div>`}
    <p class="hint muted" style="margin:0">O stock entra quando uma ordem de produção é dada como pronta e sai nas vendas rápidas e nas encomendas ("Usar do stock" na encomenda). O mínimo de cada artigo vale para cada variante.</p></section>`;
}

/* ---------- venda rápida (feiras e mercados) ---------- */
// venda: {id, number VD-AAAA-NNN, date, at, event, lines:[{partId, variantId, variantName, desc, qty, price (com IVA), vatRate, cost}], disc, total, net, pay, cash, note}
let CART = [];
const PAYS = [['dinheiro', 'Dinheiro'], ['mbway', 'MB Way'], ['cartao', 'Cartão'], ['outro', 'Outro']];
const saleEvent = () => { try{ return localStorage.getItem('saleEvent') || ''; }catch(e){ return ''; } };
function cartTotals(disc = +CART.disc || 0){
  const lines = CART.filter(l => l.qty > 0), gross = lines.reduce((a, l) => a + l.price * l.qty, 0), d = Math.min(Math.max(0, disc), gross), f = gross ? (gross - d) / gross : 1;
  const net = lines.reduce((a, l) => a + l.price * l.qty * f / (1 + (+l.vatRate || 0) / 100), 0);
  return {lines, gross:r2(gross), disc:r2(d), total:r2(gross - d), net:r2(net), units:lines.reduce((a, l) => a + l.qty, 0)};
}
function cartAdd(p, v){
  const k = p.id + '|' + (v ? v.id : ''), ex = CART.find(l => l.k === k);
  if (ex) ex.qty++;
  else CART.push({k, partId:p.id, variantId:v ? v.id : '', variantName:v ? v.name : '', desc:p.name + (v ? ' — ' + v.name : ''), qty:1, price:r2(partPrice(p)), vatRate:vatOf(p), cost:r2(unitCostOf(p)), thumb:p.thumb || ''});
  renderCart();
}
function renderCart(){
  const box = $('#cart'); if (!box) return;
  const t = cartTotals();
  box.innerHTML = t.lines.length ? `<div class="cart-lines">${t.lines.map(l => `<div class="cart-l"><span class="cl-n">${esc(l.desc)}<small>${eur(l.price)}${l.partId && stockQty(l.partId, l.variantId) - l.qty < 0 ? ' · <b class="neg-txt">sem stock</b>' : ''}</small></span><span class="cl-q"><button type="button" class="btn ghost sm" data-act="cart-dec" data-k="${esc(l.k)}" aria-label="Menos">−</button><b class="num">${l.qty}</b><button type="button" class="btn ghost sm" data-act="cart-inc" data-k="${esc(l.k)}" aria-label="Mais">+</button></span><b class="num cl-t">${eur(l.price * l.qty)}</b></div>`).join('')}</div>
    <div class="cart-foot">${CART.disc ? `<span class="muted">Desconto −${eur(t.disc)}</span>` : ''}<button type="button" class="linkbtn" data-act="cart-disc">${CART.disc ? 'Mudar desconto' : 'Desconto'}</button><button type="button" class="linkbtn" data-act="cart-clear">Limpar</button></div>
    <button type="button" class="btn primary cart-pay" data-act="cart-pay">Cobrar ${eur(t.total)} <small>${t.units} artigo${t.units === 1 ? '' : 's'}</small></button>
    <button type="button" class="btn cart-order" data-act="pos-order">Por encomenda (personalizado, com sinal)</button>`
    : '<p class="muted" style="margin:0">Toque nos artigos para os juntar à venda.</p>';
  box.innerHTML += `${posExtras().length ? `<div class="pos-extras">${posExtras().map(x => `<button type="button" class="chip" data-act="pos-extra" data-id="${x.id}">+ ${esc(x.name)} ${eur(x.price)}</button>`).join('')}</div>` : ''}<div class="pos-more"><button type="button" class="btn ghost sm" data-act="new-lead" data-v="pessoa">+ Interessado</button></div>`;
}
function posPick(p){
  const vs = variantsOf(p); if (!vs.length){ cartAdd(p); return; }
  openDlg(p.name, `<div class="pos-vars">${vs.map(v => `<button type="button" class="btn" data-act="pos-addv" data-id="${p.id}" data-v="${v.id}">${esc(v.name)}<small>${stockQty(p.id, v.id)} em stock</small></button>`).join('')}</div>`, {submit:''});
}
function posCode(t){
  const r = findByCode(t);
  if (!r){ toast(`Não há nenhum artigo com o código ${String(t).trim()}.`); return; }
  if (r.v) cartAdd(r.p, r.v); else posPick(r.p);
}
document.addEventListener('keydown', e => { if (e.target && e.target.id === 'todo-text' && e.key === 'Enter'){ e.preventDefault(); const b = document.querySelector('[data-act="todo-add"]'); if (b) b.click(); } });
document.addEventListener('keydown', e => { if (e.target && e.target.id === 'pos-code' && e.key === 'Enter'){ e.preventDefault(); const t = e.target.value; e.target.value = ''; if (t.trim()) posCode(t); } });
function salePayDlg(){
  const t = cartTotals(); if (!t.lines.length) return;
  openDlg(`Cobrar ${eur(t.total)}`, `<div class="pay-grid">${PAYS.map(([k, l], i) => `<label class="pay-opt"><input type="radio" name="sp-pay" value="${k}" ${i === 0 ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <div class="row" id="sp-cash-w">${F('sp-cash', 'Valor recebido (€)', inp('sp-cash', '', 'number', 'min="0" step="0.01" inputmode="decimal"'))}<div class="field"><label>Troco</label><b class="num" id="sp-change" style="font-size:1.4rem">—</b></div></div>
    <div class="cash-quick">${[5, 10, 20, 50].filter(v => v >= t.total).slice(0, 3).map(v => `<button type="button" class="btn sm" data-act="sp-cash" data-v="${v}">${v} €</button>`).join('')}<button type="button" class="btn sm" data-act="sp-cash" data-v="${t.total}">Certo</button></div>
    ${F('sp-note', 'Nota (opcional)', inp('sp-note', '', 'text', 'placeholder="ex.: cliente pediu embrulho"'))}`,
  {submit:'Confirmar venda', input: () => {
    const pay = (document.querySelector('[name="sp-pay"]:checked') || {}).value; $('#sp-cash-w').hidden = pay !== 'dinheiro'; document.querySelector('.cash-quick').hidden = pay !== 'dinheiro';
    const c = numv('sp-cash'); $('#sp-change').textContent = c ? (c >= t.total ? eur(c - t.total) : 'falta ' + eur(t.total - c)) : '—';
  }, handler: async () => {
    const pay = (document.querySelector('[name="sp-pay"]:checked') || {}).value || 'dinheiro';
    const sale = {id:uid(), number:nextNumber(S.sales, 'VD'), date:today(), at:new Date().toISOString(), fairId:(saleFair() || {}).id || '', event:(saleFair() || {}).name || saleEvent(), lines:t.lines.map(({k, thumb, ...l}) => l), disc:t.disc, gross:t.gross, total:t.total, net:t.net, pay, cash:pay === 'dinheiro' ? numv('sp-cash') || null : null, note:val('sp-note').trim()};
    await put('sales', sale);
    for (const l of sale.lines.filter(l => l.partId)) await stockMove({partId:l.partId, variantId:l.variantId, variantName:l.variantName, qty:-l.qty, kind:'venda', ref:sale.number, refId:sale.id});
    const su = usesWithCost(sale.lines.filter(l => l.stockId).map(l => ({stockId:l.stockId, qty:(+l.sqty || 1) * l.qty})));
    if (su.length){ await applyStock([], su); await put('sales', {...sale, stockUses:su}); }
    CART = []; closeDlg(); toast(`Venda ${sale.number}: ${eur(sale.total)} (${(PAYS.find(x => x[0] === pay) || [, ''])[1]}).${!online || !navigator.onLine ? ' Guardada neste aparelho; será enviada quando houver rede.' : ''}`); render();
  }});
}
async function saleCancel(id){
  const sale = S.sales.find(x => x.id === id); if (!sale) return;
  for (const m of S.fstock.filter(m => m.refId === id && m.kind === 'venda')) await del('fstock', m.id);
  if ((sale.stockUses || []).length) await applyStock(sale.stockUses, []);
  await del('sales', id); toast(`Venda ${sale.number} anulada; os artigos voltaram ao stock.`); render();
}
function vSale(){
  const arts = S.parts.filter(isArt).filter(p => hasFixed(p) || true).sort((a, b) => (stockAny(b.id) - stockAny(a.id)) || a.name.localeCompare(b.name, 'pt'));
  const ev = saleEvent(), day = st.saleDay || today(), fair = saleFair(), fairsNow = S.fairs.filter(f => fairOn(f)), cash = cashOpen();
  const sales = S.sales.filter(x => x.date === day).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  const by = k => sales.reduce((m, x) => (m[x[k] || ''] = (m[x[k] || ''] || 0) + x.total, m), {});
  const tot = sales.reduce((a, x) => a + x.total, 0), units = sales.reduce((a, x) => a + x.lines.reduce((b, l) => b + l.qty, 0), 0);
  const tile = p => { const vs = variantsOf(p), q = vs.length ? vs.reduce((a, v) => a + stockQty(p.id, v.id), 0) + stockQty(p.id, '') : stockQty(p.id, ''); return `<button type="button" class="pos-tile" data-act="pos-add" data-id="${p.id}">${p.thumb ? `<img src="${esc(p.thumb)}" alt="">` : `<span class="pos-ph">${serraSvg('currentColor', 22)}</span>`}<b>${esc(p.name)}</b><span class="pos-p num">${eur(partPrice(p))}</span><small class="${q > 0 ? '' : 'neg-txt'}">${q > 0 ? q + ' em stock' : 'sem stock'}${vs.length ? ` · ${vs.length} variantes` : ''}</small></button>`; };
  setTimeout(renderCart, 0);
  return `<div class="page-h"><div><div class="eyebrow">Vendas</div><h1>Venda rápida</h1><p class="muted">Registo interno de vendas em feiras e mercados (não emite fatura). Desconta do stock de artigos prontos.</p></div><div class="actions"><a class="btn" href="#feiras">Feiras</a><a class="btn" href="#stock">Artigos prontos</a></div></div>
    <div class="pos-top">
      ${fairsNow.length ? F('pos-fair', 'Feira', sel('pos-fair', [...fairsNow.map(f => [f.id, f.name]), ['', 'Outra / sem feira']], fair ? fair.id : '')) : ''}
      ${fair ? '' : F('pos-event', fairsNow.length ? 'Local' : 'Feira ou local', inp('pos-event', ev, 'text', 'placeholder="ex.: Mercado de Natal de Braga"'))}
      <div class="field pos-code-f"><label for="pos-code">Código do artigo</label><div class="pos-code"><input id="pos-code" autocomplete="off" placeholder="leitor ou teclado + Enter" enterkeyhint="done"><button type="button" class="btn" data-act="pos-scan" title="Ler com a câmara">Câmara</button></div></div>
      <div class="pos-cash">${cash ? `<span><span class="pill ok">Caixa aberta</span> desde as ${(cash.openedAt || '').slice(11, 16)} · troco ${eur(cash.openCash)}</span><button type="button" class="btn sm" data-act="cash-close">Fechar caixa</button>` : `<span class="muted">Caixa fechada</span><button type="button" class="btn sm" data-act="cash-open">Abrir caixa</button>`}</div>
    </div>
    <div class="pos"><section class="pos-grid">${arts.length ? arts.map(tile).join('') : '<div class="empty">Ainda não há artigos. Crie-os em Peças.</div>'}</section>
      <aside class="panel pos-cart"><h2>Venda</h2><div id="cart"></div></aside></div>
    <section class="panel"><div class="panel-h"><div><h2>Vendas de ${day === today() ? 'hoje' : fmtDate(day)}</h2><small class="muted">${sales.length} venda${sales.length === 1 ? '' : 's'} · ${units} artigos · <b>${eur(tot)}</b>${Object.keys(by('pay')).length ? ' · ' + Object.entries(by('pay')).map(([k, v]) => `${(PAYS.find(x => x[0] === k) || [, k])[1]} ${eur(v)}`).join(' · ') : ''}</small></div><input type="date" id="pos-day" value="${day}" aria-label="Dia" style="max-width:170px"></div>
      ${sales.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Hora</th><th>Artigos</th><th>Local</th><th>Pagamento</th><th class="r">Total</th><th></th></tr></thead><tbody>
        ${sales.map(x => `<tr><td class="mono">${esc(x.number)}</td><td>${(x.at || '').slice(11, 16)}</td><td>${x.lines.map(l => `${l.qty} × ${esc(l.desc)}`).join(', ')}${x.note ? `<br><small class="muted">${esc(x.note)}</small>` : ''}</td><td>${esc(x.event || '—')}</td><td>${(PAYS.find(p => p[0] === x.pay) || [, x.pay])[1]}</td><td class="r num"><b>${eur(x.total)}</b>${x.disc ? `<br><small class="muted">desc. ${eur(x.disc)}</small>` : ''}</td><td class="r"><button class="btn ghost sm danger" data-act="sale-cancel" data-id="${x.id}">Anular</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Sem vendas neste dia.</div>'}</section>`;
}
function salesPanel(){
  const per = st.profPer || 'ano', t = today(), from = per === 'mes' ? t.slice(0, 7) + '-01' : per === '3m' ? addDaysStr(t, -91) : per === 'ano' ? t.slice(0, 4) + '-01-01' : '';
  const ss = S.sales.filter(x => !from || x.date >= from); if (!ss.length) return '';
  const ev = {}; ss.forEach(x => { const k = x.event || 'Sem local', e = ev[k] = ev[k] || {n:0, units:0, total:0, net:0, cost:0, days:new Set()}; e.n++; e.total += x.total; e.net += x.net; e.cost += x.lines.reduce((a, l) => a + (+l.cost || 0) * l.qty, 0); e.units += x.lines.reduce((a, l) => a + l.qty, 0); e.days.add(x.date); });
  return `<section class="panel"><div class="panel-h"><h2>Vendas rápidas por feira ou local</h2><span class="muted">${PROF_PER[per]}</span></div><div class="tbl-wrap"><table><thead><tr><th>Local</th><th class="r">Dias</th><th class="r">Vendas</th><th class="r">Artigos</th><th class="r">Recebido</th><th class="r">Sem IVA</th><th class="r">Lucro</th></tr></thead><tbody>
    ${Object.entries(ev).sort((a, b) => b[1].total - a[1].total).map(([k, e]) => `<tr><td>${esc(k)}</td><td class="r num">${e.days.size}</td><td class="r num">${e.n}</td><td class="r num">${e.units}</td><td class="r num">${eur(e.total)}</td><td class="r num">${eur(e.net)}</td><td class="r num ${e.net - e.cost < 0 ? 'neg-txt' : ''}"><b>${eur(e.net - e.cost)}</b></td></tr>`).join('')}
  </tbody></table></div><p class="hint muted" style="margin:0">Lucro = valor sem IVA − custo de produção do artigo no momento da venda.</p></section>`;
}

/* ---------- página da encomenda para o cliente e avisos ---------- */
const TRACK = {CTT:c => `https://appserver.ctt.pt/CustomerArea/PublicArea_Detail?ObjectCodeInput=${encodeURIComponent(c)}&SearchInput=${encodeURIComponent(c)}`, 'CTT Expresso':c => `https://appserver.ctt.pt/CustomerArea/PublicArea_Detail?ObjectCodeInput=${encodeURIComponent(c)}&SearchInput=${encodeURIComponent(c)}`, DPD:c => `https://tracking.dpd.pt/track-and-trace?reference=${encodeURIComponent(c)}`, GLS:c => `https://gls-group.com/PT/pt/seguir-envio?match=${encodeURIComponent(c)}`};
const trackUrl = sh => !sh || !sh.code ? '' : sh.url || (TRACK[sh.carrier] ? TRACK[sh.carrier](sh.code) : '');
const orderShareUrl = o => location.origin + location.pathname + '#pedido=' + o.share.token;
function orderSnap(o){
  const s = settings(), t = orderState(o), sh = o.ship || {};
  const steps = [['recebida', 'Encomenda recebida', true], ['producao', 'Em produção', ['em_producao', 'acabamento', 'pronta', 'entregue'].includes(t.status)], ['pronta', 'Pronta', ['pronta', 'entregue'].includes(t.status) || !!sh.code], ['enviada', sh.code ? 'Enviada' : 'Entregue', !!sh.code || t.status === 'entregue']];
  if (sh.code) steps.push(['entregue', 'Entregue', t.status === 'entregue']);
  return {number:o.number, client:(clientName(o) || '').split(' ')[0], date:o.date, due:o.due, status:t.status, cancelled:o.closed === 'cancelada', pct:Math.round(t.pct * 100),
    steps:steps.map(([k, l, d]) => ({k, l, d})), items:(o.items || []).map(it => ({desc:it.desc, qty:+it.qty || 1})), deliveredAt:o.deliveredAt || '',
    ship:sh.code ? {carrier:sh.carrier || '', code:sh.code, url:trackUrl(sh), at:sh.at || ''} : null,
    company:{name:s.company, brand:isBrand(s), color:docColor(s), email:s.cEmail, phone:s.cPhone, web:s.cWeb, nif:s.cNif, logo:isBrand(s) ? '' : s.logo}};
}
async function orderLink(o){
  o = cp(S.orders.find(x => x.id === o.id) || o);
  if (!o.share) o.share = {token:shareToken(), at:new Date().toISOString()};
  o.share.snap = orderSnap(o); await put('orders', o); return o;
}
// mantém atualizada a página pública das encomendas partilhadas (o estado depende das impressões e dos acabamentos)
let syncT = 0;
function syncOrderShares(){ clearTimeout(syncT); syncT = setTimeout(async () => {
  if (!WS || !online) return;
  for (const o of S.orders.filter(o => o.share && o.share.token)){ const sn = orderSnap(o); if (JSON.stringify(sn) !== JSON.stringify(o.share.snap)) await put('orders', {...o, share:{...o.share, snap:sn}}).catch(() => {}); }
}, 1500); }
const NOTICE = {pronta:'Pronta (levantar ou combinar entrega)', enviada:'Enviada (com seguimento)', estado:'Ponto de situação (com link)'};
function noticeText(o, kind){
  const first = (clientName(o) || '').split(' ')[0], co = isBrand() ? 'Serras3D' : settings().company, link = o.share ? orderShareUrl(o) : '', sh = o.ship || {};
  const hi = `Olá${first ? ' ' + first : ''}!`;
  if (kind === 'pronta') return `${hi} A sua encomenda ${o.number} está pronta. ${orderMoney(o).due > .004 ? `Falta pagar ${eur(orderMoney(o).due)}. ` : ''}Diga-me quando lhe dá jeito levantar ou se prefere que a envie.${link ? ` Acompanhe aqui: ${link}` : ''} Obrigado! ${co}`;
  if (kind === 'enviada') return `${hi} A sua encomenda ${o.number} foi enviada${sh.carrier ? ' por ' + sh.carrier : ''}.${sh.code ? ` Código de seguimento: ${sh.code}.` : ''}${trackUrl(sh) ? ` Pode seguir o envio aqui: ${trackUrl(sh)}` : ''}${link ? ` Estado da encomenda: ${link}` : ''} Obrigado! ${co}`;
  const t = orderState(o);
  return `${hi} Ponto de situação da encomenda ${o.number}: ${OSTATUS[t.status][0].toLowerCase()}${t.total ? ` (${t.done} de ${t.total} peças impressas)` : ''}. Prazo previsto: ${fmtDate(o.due)}.${link ? ` Pode acompanhar aqui: ${link}` : ''} ${co}`;
}
function noticeDlg(o, kind){
  o = S.orders.find(x => x.id === o.id) || o;
  const cl = S.clients.find(c => c.id === o.clientId) || {}, phone = String(cl.phone || '').replace(/\D/g, ''), wa = phone ? (phone.length === 9 ? '351' + phone : phone) : '';
  kind = kind || (o.ship && o.ship.code ? 'enviada' : orderState(o).status === 'pronta' ? 'pronta' : 'estado');
  openDlg(`Avisar o cliente · ${o.number}`, `${F('nt-kind', 'Mensagem', sel('nt-kind', Object.entries(NOTICE), kind))}
    ${F('nt-msg', 'Texto', `<textarea id="nt-msg" style="min-height:130px">${esc(noticeText(o, kind))}</textarea>`)}
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="btn" data-act="nt-send" data-via="whatsapp" data-to="${esc(wa)}">WhatsApp${wa ? '' : ' (escolher contacto)'}</button>${cl.email ? `<button type="button" class="btn" data-act="nt-send" data-via="email" data-to="${esc(cl.email)}">Email</button>` : ''}<button type="button" class="btn" data-act="nt-send" data-via="copia">Copiar</button></div>
    ${o.share ? '' : '<p class="muted" style="margin:0;font-size:.82rem">Dica: crie o link de acompanhamento ("Link para o cliente") para a mensagem levar o estado da encomenda.</p>'}
    ${(o.notices || []).length ? `<p class="muted" style="margin:0;font-size:.82rem">Avisos enviados: ${o.notices.map(n => `${NOTICE[n.kind] ? NOTICE[n.kind].split(' (')[0] : n.kind} a ${fmtDT(n.at)}`).join(' · ')}</p>` : ''}`,
  {submit:'', input: e => { if (e && e.target && e.target.id === 'nt-kind') $('#nt-msg').value = noticeText(o, val('nt-kind')); }});
  noticeDlg.o = o;
}
function orderShareDlg(o){
  const url = orderShareUrl(o), msg = `Olá${clientName(o) ? ' ' + clientName(o).split(' ')[0] : ''}! Pode acompanhar a sua encomenda ${o.number} aqui: ${url}`;
  openDlg(`Link de acompanhamento · ${o.number}`, `<p style="margin:0">O cliente vê o estado da encomenda (recebida, em produção, pronta, enviada), o prazo, os artigos e o seguimento do envio. Não vê valores, custos nem notas internas. A página atualiza-se sozinha.</p>
    <div class="field"><label for="osh-url">Link</label><input id="osh-url" readonly value="${esc(url)}"></div>
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="btn" data-act="osh-copy">Copiar link</button><a class="btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">Enviar por WhatsApp</a></div>`,
  {submit:'', extra:`<div class="actions"><button type="button" class="btn danger" data-act="osh-off" data-id="${o.id}">Desativar link</button></div>`});
}
async function publicOrder(token){
  document.body.classList.add('auth-mode', 'pub-mode');
  const box = $('#auth'); box.hidden = false; $('#app').hidden = true;
  box.innerHTML = '<div class="pub"><p class="muted">A abrir a encomenda…</p></div>';
  let r;
  try{ const {data, error} = await sb.rpc('order_public', {p_token:token}); if (error) throw error; r = data; }
  catch(e){ box.innerHTML = '<div class="pub"><h1>Sem ligação</h1><p>Não foi possível abrir a encomenda. Verifique a ligação à internet e tente de novo.</p><button class="btn" onclick="location.reload()">Tentar de novo</button></div>'; return; }
  if (!r || !r.snap){ box.innerHTML = '<div class="pub"><h1>Encomenda indisponível</h1><p>Este link já não está ativo. Contacte quem lhe enviou o link.</p></div>'; return; }
  const o = r.snap, co = o.company || {};
  document.title = `Encomenda ${o.number} · ${co.brand ? 'Serras3D' : co.name || ''}`;
  if (co.color) box.style.setProperty('--accent', co.color);
  const cur = o.steps.filter(x => x.d).length - 1;
  box.innerHTML = `<div class="pub">${pubHead(co)}
    <h1>Encomenda ${esc(o.number)}</h1><p class="muted" style="margin-top:-6px">${o.client ? 'Olá ' + esc(o.client) + '! ' : ''}Encomenda de ${fmtDate(o.date)}.</p>
    ${o.cancelled ? '<div class="badbox">Esta encomenda foi cancelada.</div>' : `<ol class="otrack">${o.steps.map((x, i) => `<li class="${x.d ? 'done' : ''} ${i === cur ? 'cur' : ''}"><span></span>${esc(x.l)}</li>`).join('')}</ol>`}
    <div class="pub-box">${o.status === 'entregue' ? `<b>Entregue${o.deliveredAt ? ' a ' + fmtDate(o.deliveredAt) : ''}.</b> Obrigado pela preferência!` : o.ship ? `<b>Enviada${o.ship.carrier ? ' por ' + esc(o.ship.carrier) : ''}.</b> Código de seguimento: <b class="mono">${esc(o.ship.code)}</b>${o.ship.url ? `<br><a class="btn primary" style="margin-top:10px" target="_blank" rel="noopener" href="${esc(o.ship.url)}">Seguir o envio</a>` : ''}` : o.status === 'pronta' ? '<b>A sua encomenda está pronta!</b> Vamos combinar consigo a entrega ou o levantamento.' : `Prazo previsto: <b>${fmtDate(o.due)}</b>${o.pct ? ` · ${o.pct}% das peças já impressas` : ''}.`}</div>
    <h2>Artigos</h2><ul class="pub-items">${o.items.map(i => `<li><span>${esc(i.desc)}</span><b class="num">× ${i.qty}</b></li>`).join('')}</ul>
    <p class="muted" style="font-size:.85rem">Dúvidas? ${esc([co.phone, co.email].filter(Boolean).join(' · ') || 'Contacte-nos.')}</p></div>`;
}

/* ---------- feiras ---------- */
// feira: {id, name, place, start, end, standCost, travelCost, otherCost, notes}
const fairDays = f => f && f.start ? Math.max(1, Math.round((new Date((f.end || f.start) + 'T12:00') - new Date(f.start + 'T12:00')) / 864e5) + 1) : 1;
const fairCosts = f => (+f.standCost || 0) + (+f.travelCost || 0) + (+f.otherCost || 0);
const fairOn = (f, d = today()) => !!f.start && f.start <= d && d <= (f.end || f.start);
const fairSales = f => S.sales.filter(x => x.fairId === f.id);
const saleLinesCost = x => x.lines.reduce((a, l) => a + (+l.cost || 0) * l.qty, 0);
function fairResult(f){
  const ss = fairSales(f), total = ss.reduce((a, x) => a + x.total, 0), net = ss.reduce((a, x) => a + x.net, 0), cost = ss.reduce((a, x) => a + saleLinesCost(x), 0);
  const units = ss.reduce((a, x) => a + x.lines.reduce((b, l) => b + l.qty, 0), 0), costs = fairCosts(f);
  return {n:ss.length, units, total, net, cost, costs, profit:net - cost - costs, perDay:(net - cost - costs) / fairDays(f)};
}
// o que levar: média de unidades vendidas por dia nas feiras anteriores × dias desta feira (+20%)
function fairSuggest(f){
  const past = S.fairs.filter(x => x.id !== f.id && fairSales(x).length);
  let ss, days, basis;
  const gone = x => fairOn(x) ? Math.max(1, Math.round((new Date(today() + 'T12:00') - new Date(x.start + 'T12:00')) / 864e5) + 1) : fairDays(x);
  if (past.length){ ss = past.flatMap(fairSales); days = past.reduce((a, x) => a + gone(x), 0); basis = `${past.length} feira${past.length === 1 ? '' : 's'} anterior${past.length === 1 ? '' : 'es'} (${days} dia${days === 1 ? '' : 's'})`; }
  else { ss = S.sales; days = new Set(ss.map(x => x.date)).size; basis = days ? `vendas rápidas de ${days} dia${days === 1 ? '' : 's'}` : ''; }
  if (!ss.length) return {basis:'', rows:[]};
  const by = {};
  ss.forEach(x => x.lines.forEach(l => { const k = l.partId + '|' + (l.variantId || ''); const r = by[k] = by[k] || {partId:l.partId, vid:l.variantId || '', name:l.desc, units:0}; r.units += l.qty; }));
  const rows = Object.values(by).filter(r => S.parts.some(p => p.id === r.partId)).map(r => { const want = Math.ceil(r.units / Math.max(1, days) * fairDays(f) * 1.2), have = stockQty(r.partId, r.vid), prod = inProduction(r.partId, r.vid);
    return {...r, want, have, prod, short:Math.max(0, want - have - prod)}; }).sort((a, b) => b.want - a.want);
  return {basis, rows};
}
function fairForm(f){
  const isNew = !f; f = f ? cp(f) : {id:uid(), name:'', place:'', start:today(), end:today(), standCost:0, travelCost:0, otherCost:0, notes:''};
  const r = isNew ? null : fairResult(f), sg = fairSuggest(f), cs = S.cash.filter(c => c.fairId === f.id).sort((a, b) => (a.openedAt || '').localeCompare(b.openedAt || ''));
  openDlg(isNew ? 'Nova feira' : f.name, `<div class="row">${F('fa-name', 'Nome', inp('fa-name', f.name, 'text', 'placeholder="ex.: Mercado de Natal de Braga"'))}${F('fa-place', 'Local', inp('fa-place', f.place || '', 'text'))}</div>
    <div class="row">${F('fa-start', 'Início', inp('fa-start', f.start, 'date'))}${F('fa-end', 'Fim', inp('fa-end', f.end || f.start, 'date'))}</div>
    <div class="row">${F('fa-stand', 'Espaço / banca (€)', inp('fa-stand', f.standCost || 0, 'number', 'min="0" step="0.01"'))}${F('fa-travel', 'Deslocação (€)', inp('fa-travel', f.travelCost || 0, 'number', 'min="0" step="0.01"'))}${F('fa-other', 'Outros custos (€)', inp('fa-other', f.otherCost || 0, 'number', 'min="0" step="0.01"'))}</div>
    ${F('fa-notes', 'Notas', `<textarea id="fa-notes" placeholder="ex.: montar às 9h, levar extensão e toalha">${esc(f.notes || '')}</textarea>`)}
    ${r && r.n ? `<h3>Resultado</h3><div class="ckpis"><div class="kpi"><span>Vendas</span><b>${r.n} · ${r.units} art.</b></div><div class="kpi"><span>Recebido</span><b>${eur(r.total)}</b></div><div class="kpi"><span>Sem IVA</span><b>${eur(r.net)}</b></div><div class="kpi"><span>Custo dos artigos</span><b>${eur(r.cost)}</b></div><div class="kpi"><span>Custos da feira</span><b>${eur(r.costs)}</b></div><div class="kpi ${r.profit < 0 ? 'bad' : ''}"><span>Lucro da feira</span><b>${eur(r.profit)}</b></div></div>` : ''}
    ${cs.length ? `<h3>Caixas</h3><ul class="alerts">${cs.map(c => `<li><span class="pill ${c.closedAt ? (Math.abs(c.diff || 0) < .01 ? 'ok' : 'warn') : 'info'}">${c.closedAt ? (Math.abs(c.diff || 0) < .01 ? 'Certa' : (c.diff > 0 ? '+' : '') + eur(c.diff)) : 'Aberta'}</span><div class="txt">${fmtDate(c.date)} · troco inicial ${eur(c.openCash)}<small>${c.closedAt ? `Fechada às ${c.closedAt.slice(11, 16)} · dinheiro contado ${eur((c.counted || {}).dinheiro || 0)} (esperado ${eur((c.expected || {}).dinheiro || 0)})${c.note ? ' · ' + esc(c.note) : ''}` : `Aberta às ${(c.openedAt || '').slice(11, 16)}`}</small></div></li>`).join('')}</ul>` : ''}
    <h3>O que levar</h3>${sg.rows.length ? `<p class="muted" style="margin:0;font-size:.85rem">Sugestão com base em ${esc(sg.basis)}, para ${fairDays(f)} dia${fairDays(f) === 1 ? '' : 's'} (+20% de margem).</p>
      <div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Levar</th><th class="r">Em stock</th><th class="r">Em produção</th><th class="r">Faltam</th><th></th></tr></thead><tbody>
      ${sg.rows.map(x => `<tr><td>${esc(x.name)}</td><td class="r num"><b>${x.want}</b></td><td class="r num">${x.have}</td><td class="r num">${x.prod || '—'}</td><td class="r num ${x.short ? 'neg-txt' : ''}">${x.short || '—'}</td><td class="r">${x.short ? `<button type="button" class="btn sm" data-act="restock" data-id="${x.partId}" data-v="${x.vid}" data-n="${x.short}">Produzir ${x.short}</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted" style="margin:0">Ainda não há vendas para basear a sugestão. Depois da primeira feira, a app sugere quantidades.</p>'}`,
  {wide:!isNew, extra:isNew ? '' : `<div class="actions"><button type="button" class="btn danger" data-act="del" data-col="fairs" data-id="${f.id}">Eliminar</button></div>`, handler: async () => {
    const n = {...f, name:val('fa-name').trim(), place:val('fa-place').trim(), start:val('fa-start'), end:val('fa-end') < val('fa-start') ? val('fa-start') : val('fa-end'), standCost:numv('fa-stand'), travelCost:numv('fa-travel'), otherCost:numv('fa-other'), notes:val('fa-notes').trim()};
    if (!n.name){ toast('Indique o nome da feira.'); return; }
    await put('fairs', n); closeDlg(); toast(isNew ? 'Feira criada.' : 'Feira guardada.'); render();
  }});
}
function vFairs(){
  const t = today(), fs = [...S.fairs].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const next = fs.filter(f => (f.end || f.start) >= t).reverse(), past = fs.filter(f => (f.end || f.start) < t);
  const row = f => { const r = fairResult(f); return `<tr class="click" data-act="edit-fair" data-id="${f.id}" tabindex="0"><td><b>${esc(f.name)}</b>${fairOn(f) ? ' <span class="pill ok">a decorrer</span>' : ''}<br><small class="muted">${esc(f.place || '')}</small></td><td>${fmtDate(f.start)}${f.end && f.end !== f.start ? ' – ' + fmtDate(f.end) : ''}</td><td class="r num">${fairDays(f)}</td><td class="r num">${r.n ? eur(r.total) : '—'}</td><td class="r num">${eur(r.costs)}</td><td class="r num ${r.profit < 0 ? 'neg-txt' : ''}">${r.n || r.costs ? `<b>${eur(r.profit)}</b>` : '—'}</td><td class="r num">${r.n ? eur(r.perDay) : '—'}</td></tr>`; };
  const tbl = list => `<div class="tbl-wrap"><table><thead><tr><th>Feira</th><th>Datas</th><th class="r">Dias</th><th class="r">Vendas</th><th class="r">Custos</th><th class="r">Lucro</th><th class="r">Lucro/dia</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>`;
  return `<div class="page-h"><div><div class="eyebrow">Vendas</div><h1>Feiras e campanhas</h1><p class="muted">Agenda das feiras e mercados, custos, o que levar e o lucro de cada uma; datas fortes do ano.</p></div><div class="actions"><a class="btn" href="#venda">Venda rápida</a><button class="btn primary" data-act="new-fair">Nova feira</button></div></div>
    <section class="panel"><div class="panel-h"><h2>Próximas campanhas</h2><a class="btn ghost sm" href="#definicoes">Escolher datas</a></div>${campaignsHtml(6)}</section>
    <section class="panel"><div class="panel-h"><h2>Próximas feiras</h2></div>${next.length ? tbl(next) : '<div class="empty">Sem feiras marcadas. Use <b>Nova feira</b>.</div>'}</section>
    ${past.length ? `<section class="panel"><div class="panel-h"><h2>Anteriores</h2></div>${tbl(past)}<p class="hint muted" style="margin:0">Lucro = vendas sem IVA − custo de produção dos artigos − custos da feira (espaço, deslocação e outros).</p></section>` : ''}`;
}

/* ---------- caixa (abrir com troco, fechar com contagem) ---------- */
// caixa: {id, fairId, date, openCash, openedAt, closedAt, counted:{dinheiro, mbway, cartao, outro}, expected:{…}, diff, note}
const saleFair = () => { let id = ''; try{ id = localStorage.getItem('saleFair') || ''; }catch(e){} const f = S.fairs.find(x => x.id === id); return f && fairOn(f) ? f : null; };
const cashOpen = () => { const f = saleFair(); return S.cash.find(c => c.date === today() && (c.fairId || '') === (f ? f.id : '') && !c.closedAt); };
function cashExpected(c){
  const ss = S.sales.filter(x => x.date === c.date && (x.fairId || '') === (c.fairId || '') && (x.at || '') >= (c.openedAt || '') && (!c.closedAt || (x.at || '') <= c.closedAt));
  const e = {dinheiro:+c.openCash || 0, mbway:0, cartao:0, outro:0}; ss.forEach(x => { e[x.pay] = (e[x.pay] || 0) + x.total; });
  S.orders.forEach(o => (o.payments || []).filter(p => p.pos && p.date === c.date && (p.fairId || '') === (c.fairId || '') && (p.at || '') >= (c.openedAt || '') && (!c.closedAt || (p.at || '') <= c.closedAt)).forEach(p => { e[p.payKey || 'outro'] = (e[p.payKey || 'outro'] || 0) + (+p.amount || 0); ss.push({total:+p.amount || 0}); }));
  Object.keys(e).forEach(k => e[k] = r2(e[k])); return {e, n:ss.length, total:r2(ss.reduce((a, x) => a + x.total, 0))};
}
function cashOpenDlg(){
  const f = saleFair();
  openDlg('Abrir caixa', `<p style="margin:0">${f ? `Feira: <b>${esc(f.name)}</b>` : 'Sem feira escolhida'} · ${fmtDate(today())}</p>${F('ca-open', 'Troco inicial em dinheiro (€)', inp('ca-open', 50, 'number', 'min="0" step="0.5" inputmode="decimal"'))}`,
  {submit:'Abrir caixa', handler: async () => {
    await put('cash', {id:uid(), fairId:f ? f.id : '', date:today(), openCash:numv('ca-open'), openedAt:new Date().toISOString()}); closeDlg(); toast('Caixa aberta.'); render();
  }});
}
function cashCloseDlg(){
  const c = cashOpen(); if (!c) return;
  const {e, n, total} = cashExpected(c);
  const lab = {dinheiro:'Dinheiro na caixa', mbway:'MB Way recebido', cartao:'Cartão (talões do terminal)', outro:'Outro'};
  openDlg('Fechar caixa', `<p style="margin:0">${n} venda${n === 1 ? '' : 's'} desde as ${(c.openedAt || '').slice(11, 16)} · ${eur(total)} · troco inicial ${eur(c.openCash)}</p>
    <div class="tbl-wrap"><table><thead><tr><th>Forma</th><th class="r">Esperado</th><th style="width:150px">Contado</th><th class="r">Diferença</th></tr></thead><tbody>
    ${Object.keys(lab).filter(k => k === 'dinheiro' || e[k]).map(k => `<tr><td>${lab[k]}</td><td class="r num">${eur(e[k])}</td><td>${inp('cc-' + k, k === 'dinheiro' ? '' : e[k], 'number', 'min="0" step="0.01" inputmode="decimal"')}</td><td class="r num" id="cc-d-${k}">—</td></tr>`).join('')}
    </tbody></table></div>${F('cc-note', 'Nota', inp('cc-note', '', 'text', 'placeholder="ex.: faltam 2 € de troco dado a mais"'))}
    <p id="cc-out" style="margin:0"></p>`,
  {submit:'Fechar caixa', input: () => {
    let tot = 0; Object.keys(lab).forEach(k => { const el = $('#cc-' + k); if (!el) return; const d = el.value === '' ? null : numv('cc-' + k) - e[k]; if (d != null) tot += d; $('#cc-d-' + k).innerHTML = d == null ? '—' : `<b class="${Math.abs(d) < .01 ? '' : 'neg-txt'}">${d > 0 ? '+' : ''}${eur(d)}</b>`; });
    $('#cc-out').innerHTML = $('#cc-dinheiro').value === '' ? 'Conte o dinheiro da caixa (incluindo o troco inicial).' : Math.abs(tot) < .01 ? '<b>A caixa está certa.</b>' : `Diferença total: <b class="neg-txt">${tot > 0 ? '+' : ''}${eur(tot)}</b>`;
  }, handler: async () => {
    if ($('#cc-dinheiro').value === ''){ toast('Indique o dinheiro contado.'); return; }
    const counted = {}; Object.keys(lab).forEach(k => { if ($('#cc-' + k)) counted[k] = numv('cc-' + k); });
    const diff = r2(Object.keys(counted).reduce((a, k) => a + counted[k] - e[k], 0));
    await put('cash', {...c, closedAt:new Date().toISOString(), counted, expected:e, diff, note:val('cc-note').trim()}); closeDlg();
    toast(Math.abs(diff) < .01 ? 'Caixa fechada: está certa.' : `Caixa fechada com uma diferença de ${eur(diff)}.`); render();
  }});
}

/* ---------- códigos dos artigos e etiquetas de preço ---------- */
// cada artigo recebe um código curto (A001) e cada variante um número (A001-2); vão no código de barras da etiqueta
const codeOf = (p, v) => p && p.sku ? (v ? `${p.sku}-${v.code || 0}` : p.sku) : '';
async function ensureSkus(list){
  let max = Math.max(+(S.settings.skuMax || 0), ...S.parts.map(p => +(/^A(\d+)$/.exec(p.sku || '') || [0, 0])[1]), 0), changed = false;
  for (const p0 of list){
    const p = cp(S.parts.find(x => x.id === p0.id) || p0); let ch = false;
    if (!p.sku){ p.sku = 'A' + String(++max).padStart(3, '0'); ch = true; }
    let vm = Math.max(0, ...(p.variants || []).map(v => +v.code || 0));
    (p.variants || []).forEach(v => { if (!v.code){ v.code = ++vm; ch = true; } });
    if (ch){ await put('parts', p); changed = true; }
  }
  if (max > +(S.settings.skuMax || 0)) await putSettings({...S.settings, skuMax:max});
  return changed;
}
function findByCode(t){
  t = String(t || '').trim().toUpperCase(); if (!t) return null;
  for (const p of S.parts.filter(isArt)){
    if (!p.sku) continue;
    if (p.sku.toUpperCase() === t) return {p, v:null};
    const v = variantsOf(p).find(v => `${p.sku}-${v.code}`.toUpperCase() === t); if (v) return {p, v};
  }
  return null;
}
function drawPriceLabel(doc, it, x, y, w, h, mono = true){
  const f = Math.min(w / 50, h / 30), pad = 2.2 * f, K = [0, 0, 0];
  doc.setTextColor(0); pdfSerra(doc, x + pad, y + pad, 3 * f, K);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(6.5 * f); doc.text('Serras3D', x + pad + 4.4 * f, y + pad + 2.4 * f);
  doc.setFontSize(13 * f); doc.text(pdfT(eur(it.price)), x + w - pad, y + pad + 4.2 * f, {align:'right'});
  let cy = y + pad + 9 * f; const tw = w - 2 * pad;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5 * f); doc.splitTextToSize(pdfT(it.name), tw).slice(0, 2).forEach(l => { doc.text(l, x + pad, cy); cy += 3.4 * f; });
  if (it.vname){ doc.setFont('helvetica', 'normal'); doc.setFontSize(7 * f); doc.text(pdfT(doc.splitTextToSize(pdfT(it.vname), tw)[0]), x + pad, cy); }
  const bh = 6.5 * f, by = y + h - pad - bh - 2.4 * f;
  drawBarcode(doc, it.code, x + pad * .3, by, w - pad * .6, bh);
  doc.setFont('courier', 'bold'); doc.setFontSize(6.5 * f); doc.text(it.code, x + w / 2, y + h - pad + .2, {align:'center'});
}
// térmica de 80 mm: duas etiquetas de 36 × 26 mm por linha, com linhas de corte
function priceLabelsDoc(D, items, fmt, skip = 0){
  if (fmt === 'termica'){
    const W = 80, M = 4, LW = 36, LH = 26, G = 0, rows = Math.ceil(items.length / 2), H = rows * LH + 2 * M;
    const doc = new D({unit:'mm', format:[W, Math.max(H, 30)], orientation:'portrait', compress:true});
    items.forEach((it, i) => { const r = Math.floor(i / 2), c = i % 2; drawPriceLabel(doc, it, M + c * (LW + G), M + r * LH, LW, LH); });
    doc.setDrawColor(0); doc.setLineWidth(.15); doc.setLineDashPattern([.8, .8], 0);
    for (let r = 1; r < rows; r++) doc.line(M, M + r * LH, W - M, M + r * LH);
    doc.line(M + LW, M, M + LW, M + rows * LH); doc.setLineDashPattern([], 0);
    return doc;
  }
  if (fmt === '50x30'){
    const doc = new D({unit:'mm', format:[50, 30], orientation:'landscape'});
    items.forEach((it, i) => { if (i) doc.addPage([50, 30], 'landscape'); drawPriceLabel(doc, it, 0, 0, 50, 30); });
    return doc;
  }
  const doc = new D({unit:'mm', format:'a4'}), LW = 63.5, LH = 38.1, L = 7.2, T = 15.15, PX = 66.04;
  items.forEach((it, i) => { const k = i + skip, pos = k % 21; if (k && pos === 0) doc.addPage(); drawPriceLabel(doc, it, L + (pos % 3) * PX, T + Math.floor(pos / 3) * LH, LW, LH); });
  return doc;
}
function priceLabelsDlg(onlyId){
  const rows = stockRows().filter(r => !onlyId || r.p.id === onlyId);
  if (!rows.length){ toast('Ainda não há artigos.'); return; }
  openDlg('Etiquetas de preço', `<p style="margin:0">Etiqueta com o preço e um código de barras do artigo (e da cor). Na venda rápida, leia o código com um leitor USB/Bluetooth ou com a câmara para juntar o artigo à venda.</p>
    <div class="row">${F('pl-fmt', 'Formato', sel('pl-fmt', [['termica', 'Impressora térmica 80 mm (2 por linha, 36 × 26 mm)'], ['50x30', 'Rolo de etiquetas 50 × 30 mm'], ['a4', 'Folha A4 de 21 etiquetas (63,5 × 38,1 mm)']], 'termica'))}<div class="field" id="pl-skip-w" hidden><label for="pl-skip">Começar na etiqueta nº</label>${inp('pl-skip', 1, 'number', 'min="1" max="21"')}</div></div>
    <div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Preço</th><th class="r">Em stock</th><th style="width:110px">Etiquetas</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td>${esc(r.name)}</td><td class="r num">${eur(partPrice(r.p))}</td><td class="r num">${r.qty}</td><td>${inp('pq-' + i, Math.max(0, r.qty), 'number', `min="0" step="1" data-pl="${r.p.id}|${r.vid}"`)}</td></tr>`).join('')}
    </tbody></table></div><p class="muted" id="pl-out" style="margin:0"></p>`,
  {wide:true, submit:'Gerar PDF', extra:`<div class="actions"><button type="button" class="btn" data-act="pl-thermal">Imprimir na térmica</button></div>`,
   input: () => { $('#pl-skip-w').hidden = val('pl-fmt') !== 'a4'; const n = [...document.querySelectorAll('[data-pl]')].reduce((a, i) => a + Math.max(0, Math.round(+i.value || 0)), 0); $('#pl-out').textContent = `${n} etiqueta${n === 1 ? '' : 's'}`; },
   handler: async () => { const items = await priceLabelItems(); if (!items) return;
    let jsPDF; try{ jsPDF = await ensureJsPDF(); await ensureBarcode(); }catch(e){ toast('Não foi possível carregar o gerador de PDF. Verifique a ligação.'); return; }
    const doc = priceLabelsDoc(jsPDF, items, val('pl-fmt'), Math.min(21, Math.max(1, Math.round(numv('pl-skip')))) - 1);
    await downloads.save({filename:`etiquetas-precos-${today()}.pdf`, data:doc.output('blob')}); closeDlg(); toast('PDF das etiquetas criado.'); }});
}
async function priceLabelItems(){
  const want = [...document.querySelectorAll('[data-pl]')].map(i => ({k:i.dataset.pl, n:Math.max(0, Math.round(+i.value || 0))})).filter(x => x.n);
  if (!want.length){ toast('Indique quantas etiquetas quer de cada artigo.'); return null; }
  await ensureSkus([...new Set(want.map(x => x.k.split('|')[0]))].map(id => S.parts.find(p => p.id === id)).filter(Boolean));
  const items = [];
  want.forEach(({k, n}) => { const [pid, vid] = k.split('|'), p = S.parts.find(x => x.id === pid), v = vid ? variantsOf(p).find(x => x.id === vid) : null; if (!p) return;
    for (let i = 0; i < n; i++) items.push({name:p.name, vname:v ? v.name : '', price:partPrice(p), code:codeOf(p, v)}); });
  return items;
}

/* ---------- custos fixos e resultado do mês ---------- */
const fixedMonthly = (s = settings()) => (s.fixedCosts || []).reduce((a, c) => a + (c.per === 'ano' ? (+c.eur || 0) / 12 : +c.eur || 0), 0);
function monthResult(month){
  const ords = S.orders.filter(o => !isInternal(o) && o.closed !== 'cancelada' && (o.date || '').startsWith(month)).map(orderProfit);
  const ss = S.sales.filter(x => (x.date || '').startsWith(month));
  const oRev = ords.reduce((a, p) => a + p.revenue, 0), oPro = ords.reduce((a, p) => a + p.profit, 0);
  const sRev = ss.reduce((a, x) => a + x.net, 0), sPro = sRev - ss.reduce((a, x) => a + saleLinesCost(x), 0);
  const fairs = S.fairs.filter(f => (f.start || '').startsWith(month)), fCost = fairs.reduce((a, f) => a + fairCosts(f), 0);
  const claims = S.claims.filter(c => (c.date || '').startsWith(month)), cCost = claims.reduce((a, c) => a + claimCost(c), 0);
  const fixed = fixedMonthly(), gross = oPro + sPro, net = gross - fCost - fixed - cCost, rev = oRev + sRev, margin = rev > 0 ? gross / rev : null;
  const need = net < 0 && margin > 0 ? -net / margin : null;
  return {cCost, nClaims:claims.length, nOrders:ords.length, nSales:ss.length, oRev, oPro, sRev, sPro, fCost, nFairs:fairs.length, fixed, gross, net, rev, margin, need};
}
function monthResultPanel(month){
  const r = monthResult(month), s = settings(), L = (l, v, cls = '') => `<div class="l ${cls}"><span>${l}</span><span class="num">${v}</span></div>`;
  return `<section class="panel"><div class="panel-h"><div><h2>Resultado do mês</h2><small class="muted">${new Date(month + '-15').toLocaleDateString('pt-PT', {month:'long', year:'numeric'})} · valores sem IVA</small></div><a class="btn ghost sm" href="#definicoes">Custos fixos</a></div>
    <div class="sum month-res">${L(`Lucro das encomendas (${r.nOrders})`, eur(r.oPro))}${L(`Lucro das vendas rápidas (${r.nSales})`, eur(r.sPro))}${r.fCost ? L(`Custos das feiras (${r.nFairs})`, '−' + eur(r.fCost)) : ''}${r.cCost ? L(`Reclamações (${r.nClaims})`, '−' + eur(r.cCost)) : ''}${L(`Custos fixos (${(s.fixedCosts || []).length})`, '−' + eur(r.fixed))}<hr>${L('<b>Lucro líquido</b>', `<b>${eur(r.net)}</b>`, r.net < 0 ? 'neg' : 'total')}</div>
    <p style="margin:0">${!(s.fixedCosts || []).length ? 'Indique os custos fixos (renda, internet, programas, quotas…) em Definições para ver o lucro líquido real.' : r.net >= 0 ? `<b>Custos cobertos.</b> Este mês já pagou os custos fixos${r.fCost ? ' e as feiras' : ''}.` : r.need != null ? `Faltam <b>${eur(-r.net)}</b> de lucro para cobrir os custos. Com a margem média deste mês (${num(r.margin * 100, 1)}% do valor sem IVA), são cerca de <b>${eur(r.need)}</b> em vendas sem IVA (<b>${eur(r.need * (1 + (+s.vat || 0) / 100))}</b> com IVA).` : `Faltam <b>${eur(-r.net)}</b> de lucro para cobrir os custos.`}</p></section>`;
}
function fixedCostsEditor(list){
  const row = (c = {}) => { const r = uid(); return `<div class="srow fc-row" data-r="${r}">${F('fc-n-' + r, 'Custo', inp('fc-n-' + r, c.name || '', 'text', 'placeholder="ex.: Renda da oficina"'))}${F('fc-e-' + r, 'Valor (€)', inp('fc-e-' + r, c.eur ?? '', 'number', 'min="0" step="0.01"'))}${F('fc-p-' + r, 'Período', sel('fc-p-' + r, [['mes', 'por mês'], ['ano', 'por ano']], c.per || 'mes'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover">✕</button></div>`; };
  fixedCostsEditor.row = row;
  return `<div class="items" id="fc-list">${(list || []).map(row).join('')}</div><div class="srow-add"><button type="button" class="btn sm" data-act="add-fc">Adicionar custo fixo</button></div>`;
}
const readFixedCosts = () => [...document.querySelectorAll('#fc-list .fc-row')].map(r => ({name:val('fc-n-' + r.dataset.r).trim(), eur:r2(numv('fc-e-' + r.dataset.r)), per:val('fc-p-' + r.dataset.r)})).filter(c => c.name || c.eur);

/* ---------- margem baixa nos artigos de preço fixo ---------- */
// custo atual (com os preços de hoje dos materiais) e preço sugerido (margem das Definições, nunca abaixo da margem mínima), arredondado a 0,50 €
function artMargin(p){
  if (!isArt(p) || !hasFixed(p)) return null;
  const e = expandArt(p), c = partCalc({...e, fixedPrice:null}), rate = vatOf(p), ex = +p.fixedPrice / (1 + rate / 100), m = ex > 0 ? (ex - c.cost) / ex * 100 : -100;
  const min = +(settings().minMargin ?? 25), floor = c.cost / Math.max(.05, 1 - min / 100) * (1 + rate / 100);
  const sugg = Math.ceil(Math.max(c.price, floor) * 2) / 2;
  return {p, cost:c.cost, m, min, sugg, low:m < min, rose:p.costRef ? c.cost - p.costRef : 0};
}
const lowMargins = () => S.parts.map(artMargin).filter(x => x && x.low);

/* =====================================================================
   v24 — feira, clientes, oficina e qualidade
   ===================================================================== */
const isInternal = o => !!(o && (o.stock || o.repair));
const SOURCES = ['Instagram', 'Facebook', 'Feira', 'Recomendação', 'Site', 'Google', 'Loja / revendedor', 'Empresa', 'Outro'];
const payKeyToMethod = k => ({dinheiro:'Numerário', mbway:'MB Way', cartao:'Cartão', outro:'Outro'})[k] || 'Outro';

/* ---------- pedido personalizado na feira ---------- */
function posOrderDlg(){
  const lines = CART.filter(l => l.partId && l.qty > 0);
  if (!lines.length){ toast('Junte primeiro à venda os artigos do pedido.'); return; }
  const s = settings(), t = cartTotals(), f = saleFair();
  const total = lines.reduce((a, l) => a + l.price * l.qty, 0) * (t.gross ? t.total / t.gross : 1);
  const cl = [...S.clients].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt'));
  openDlg('Pedido por encomenda', `<p style="margin:0">Para artigos feitos à medida (nome, cor, tamanho…). Cria a encomenda com o sinal pago e o cliente recebe o link para acompanhar.</p>
    <div class="row">${F('po-client', 'Cliente', sel('po-client', [['__new', '+ Cliente novo'], ...cl.map(c => [c.id, c.name])], '__new'))}</div>
    <div class="row" id="po-new">${F('po-name', 'Nome', inp('po-name', '', 'text', 'autocomplete="off"'))}${F('po-phone', 'Telemóvel', inp('po-phone', '', 'tel'))}${F('po-email', 'Email (opcional)', inp('po-email', '', 'email'))}</div>
    <div class="field"><label>Personalização de cada artigo</label><div class="items">${lines.map((l, i) => `<div class="srow">${F('po-c-' + i, `${l.qty} × ${esc(l.desc)}`, inp('po-c-' + i, '', 'text', 'placeholder="ex.: nome Maria, letras douradas"'))}</div>`).join('')}</div></div>
    <div class="row">${F('po-due', 'Pronto até', inp('po-due', addBusinessDays(today(), s.delivery || 5), 'date'))}${F('po-deliv', 'Entrega', sel('po-deliv', [['levantar', 'Levanta (na próxima feira ou na oficina)'], ['enviar', 'Enviar por correio']], 'levantar'))}</div>
    <div class="field" id="po-addr-w" hidden><label for="po-addr">Morada de envio</label><textarea id="po-addr"></textarea></div>
    <div class="row">${F('po-dep', `Sinal recebido agora (total ${eur(total)})`, inp('po-dep', Math.round(total * .5 * 2) / 2, 'number', 'min="0" step="0.5" inputmode="decimal"'))}${F('po-pay', 'Pago com', sel('po-pay', PAYS, 'dinheiro'))}</div>
    ${F('po-notes', 'Notas', '<textarea id="po-notes"></textarea>')}`,
  {wide:true, submit:'Criar encomenda', input: () => { $('#po-new').hidden = val('po-client') !== '__new'; $('#po-addr-w').hidden = val('po-deliv') !== 'enviar'; }, handler: async () => {
    let clientId = val('po-client'), client;
    if (clientId === '__new'){
      if (!val('po-name').trim()){ toast('Indique o nome do cliente.'); return; }
      client = {id:uid(), name:val('po-name').trim(), phone:val('po-phone').trim(), email:val('po-email').trim(), nif:'', address:val('po-addr').trim(), notes:'', source:'Feira', createdAt:today()};
      await put('clients', client); clientId = client.id;
    } else client = S.clients.find(c => c.id === clientId);
    const discPct = t.gross ? (t.gross - t.total) / t.gross * 100 : 0;
    const items = lines.map((l, i) => { const p = S.parts.find(x => x.id === l.partId), v = l.variantId ? variantsOf(p).find(x => x.id === l.variantId) : null;
      const it = {...expandArt(p), id:uid(), qty:l.qty, disc:r2(discPct)}; if (v) it.variant = {id:v.id, name:v.name, note:v.note || ''}; it.custom = val('po-c-' + i).trim(); return it; });
    const q = {id:'', number:'', clientId, client:client ? client.name : '', items, deliveryDays:0, notes:'', vatMode:'incl', vat:true, failure:s.failure, margin:s.margin, laborRate:s.labor, printerId:(S.printers[0] || {}).id, payAdj:50};
    const o = orderFromQuote(q);
    o.items.forEach((it, i) => { const c = items[i].custom; if (c){ it.custom = c; it.desc += ` (${c})`; } });
    const dep = Math.max(0, numv('po-dep')), pk = val('po-pay');
    Object.assign(o, {due:val('po-due'), source:'feira', fairId:f ? f.id : '', notes:[val('po-deliv') === 'enviar' ? 'Enviar para: ' + val('po-addr').trim() : 'Levanta', val('po-notes').trim()].filter(Boolean).join('\n'),
      payments:dep ? [{id:uid(), date:today(), amount:r2(dep), method:payKeyToMethod(pk), kind:'adjudicacao', note:'Sinal na feira' + (f ? ' · ' + f.name : ''), pos:true, payKey:pk, fairId:f ? f.id : '', at:new Date().toISOString()}] : []});
    await put('orders', o); S.orders.some(x => x.id === o.id) || S.orders.push(o);
    CART = CART.filter(l => !lines.includes(l));
    let n = o; try{ n = await orderLink(o); }catch(e){}
    closeDlg(); toast(`Encomenda ${o.number} criada${dep ? ` com sinal de ${eur(dep)}` : ''}.`);
    if (n.share) noticeDlg(n, 'estado'); else render();
  }});
}

/* ---------- extras rápidos na caixa (embrulho, cartão, saco…) ---------- */
// settings.posExtras [{id, name, price (com IVA), stockId, sqty}]
const posExtras = () => (settings().posExtras || []).filter(x => x && x.name);
function cartAddExtra(x){
  const k = 'x|' + x.id, ex = CART.find(l => l.k === k), st0 = x.stockId && stockById(x.stockId);
  if (ex) ex.qty++;
  else CART.push({k, partId:'', variantId:'', variantName:'', extraId:x.id, desc:x.name, qty:1, price:r2(+x.price || 0), vatRate:+settings().vat || 0, cost:st0 ? r2((+st0.avgCost || 0) * (+x.sqty || 1)) : 0, stockId:x.stockId || '', sqty:+x.sqty || 1, thumb:''});
  renderCart();
}
function posExtrasEditor(list){
  const opts = [['', '— nenhum —']].concat([...S.stock].sort((a, b) => a.name.localeCompare(b.name, 'pt')).map(x => [x.id, x.name]));
  const row = (x = {}) => { const r = x.id || uid(); return `<div class="srow px-row" data-r="${r}">${F('px-n-' + r, 'Extra', inp('px-n-' + r, x.name || '', 'text', 'placeholder="ex.: Embrulho de oferta"'))}${F('px-p-' + r, 'Preço (€, com IVA)', inp('px-p-' + r, x.price ?? '', 'number', 'min="0" step="0.05"'))}${F('px-s-' + r, 'Gasta do stock', sel('px-s-' + r, opts, x.stockId || ''))}${F('px-q-' + r, 'Quant.', inp('px-q-' + r, x.sqty || 1, 'number', 'min="0" step="any"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover">✕</button></div>`; };
  posExtrasEditor.row = row;
  return `<div class="items" id="px-list">${(list || []).map(row).join('')}</div><div class="srow-add"><button type="button" class="btn sm" data-act="add-px">Adicionar extra</button></div>`;
}
const readPosExtras = () => [...document.querySelectorAll('#px-list .px-row')].map(r => ({id:r.dataset.r, name:val('px-n-' + r.dataset.r).trim(), price:r2(numv('px-p-' + r.dataset.r)), stockId:val('px-s-' + r.dataset.r), sqty:numv('px-q-' + r.dataset.r) || 1})).filter(x => x.name);

/* ---------- interessados e empresas (leads) ---------- */
// lead: {id, kind:'pessoa'|'empresa', name, company, phone, email, interest, fairId, source, consent, consentAt, stage, nextDate, nextAction, notes, clientId, optOut, lastMsgAt, createdAt}
const STAGES = {a_contactar:['A contactar', ''], contactado:['Contactado', 'info'], proposta:['Proposta enviada', 'warn'], ganho:['Ganho', 'ok'], perdido:['Perdido', 'bad']};
const CONSENT_TXT = 'Aceito receber mensagens da Serras3D sobre novidades, artigos e próximas feiras. Posso pedir para deixar de receber a qualquer momento.';
function leadForm(l, preset = {}){
  const isNew = !l; l = l ? cp(l) : {id:uid(), kind:'pessoa', name:'', company:'', phone:'', email:'', interest:'', source:'Feira', fairId:(saleFair() || {}).id || '', consent:false, stage:'a_contactar', nextDate:'', nextAction:'', notes:'', createdAt:today(), ...preset};
  const emp = l.kind === 'empresa';
  openDlg(isNew ? (emp ? 'Nova empresa a contactar' : 'Novo interessado') : (l.company || l.name), `
    ${emp ? `<div class="row">${F('ld-company', 'Empresa', inp('ld-company', l.company, 'text'))}${F('ld-name', 'Pessoa de contacto', inp('ld-name', l.name, 'text'))}</div>` : F('ld-name', 'Nome', inp('ld-name', l.name, 'text', 'autocomplete="off"'))}
    <div class="row">${F('ld-phone', 'Telemóvel', inp('ld-phone', l.phone, 'tel'))}${F('ld-email', 'Email', inp('ld-email', l.email, 'email'))}</div>
    ${F('ld-interest', emp ? 'Ideia / necessidade' : 'Interessado em', inp('ld-interest', l.interest, 'text', emp ? 'placeholder="ex.: 100 porta-chaves com logótipo para o Natal"' : 'placeholder="ex.: bonecos de Natal, candeeiros"'))}
    <div class="row">${F('ld-source', 'Origem', sel('ld-source', SOURCES.map(x => [x, x]), l.source || 'Feira'))}${S.fairs.length ? F('ld-fair', 'Feira', sel('ld-fair', [['', '—'], ...S.fairs.map(f => [f.id, f.name])], l.fairId || '')) : ''}</div>
    ${emp ? `<div class="row">${F('ld-stage', 'Estado', sel('ld-stage', Object.entries(STAGES).map(([k, [t]]) => [k, t]), l.stage))}${F('ld-next', 'Próximo contacto', inp('ld-next', l.nextDate || '', 'date'))}${F('ld-naction', 'O que fazer', inp('ld-naction', l.nextAction || '', 'text', 'placeholder="ex.: ligar a confirmar quantidades"'))}</div>` : ''}
    <label class="check"><input type="checkbox" id="ld-consent" ${l.consent ? 'checked' : ''}> ${CONSENT_TXT}</label>
    ${l.optOut ? '<p class="badbox" style="margin:0">Pediu para deixar de receber mensagens.</p>' : ''}
    ${F('ld-notes', 'Notas', `<textarea id="ld-notes">${esc(l.notes || '')}</textarea>`)}`,
  {extra:isNew ? '' : `<div class="actions"><button type="button" class="btn danger" data-act="del" data-col="leads" data-id="${l.id}">Eliminar</button>${l.clientId ? '' : `<button type="button" class="btn" data-act="lead-client" data-id="${l.id}">Passar a cliente</button>`}${emp ? `<button type="button" class="btn" data-act="lead-quote" data-id="${l.id}">Orçamento de brinde</button>` : ''}<button type="button" class="btn" data-act="lead-optout" data-id="${l.id}">${l.optOut ? 'Voltar a aceitar mensagens' : 'Pediu para sair'}</button></div>`,
   handler: async () => {
    const n = {...l, name:val('ld-name').trim(), phone:val('ld-phone').trim(), email:val('ld-email').trim(), interest:val('ld-interest').trim(), source:val('ld-source'), notes:val('ld-notes').trim()};
    if ($('#ld-fair')) n.fairId = val('ld-fair');
    if (emp) Object.assign(n, {company:val('ld-company').trim(), stage:val('ld-stage'), nextDate:val('ld-next'), nextAction:val('ld-naction').trim()});
    const c = $('#ld-consent').checked; if (c && !l.consent) n.consentAt = new Date().toISOString(); n.consent = c;
    if (!n.name && !n.company){ toast('Indique o nome.'); return; }
    if (!n.phone && !n.email){ toast('Indique o telemóvel ou o email.'); return; }
    await put('leads', n); closeDlg(); toast(isNew ? 'Contacto guardado.' : 'Contacto atualizado.'); render();
  }});
}
async function leadToClient(l){
  const c = {id:uid(), name:l.company || l.name, phone:l.phone, email:l.email, nif:'', address:'', notes:[l.kind === 'empresa' && l.name ? 'Contacto: ' + l.name : '', l.interest].filter(Boolean).join('\n'), source:l.source || (l.kind === 'empresa' ? 'Empresa' : 'Feira'), createdAt:today()};
  await put('clients', c); await put('leads', {...l, clientId:c.id, stage:l.kind === 'empresa' && l.stage === 'a_contactar' ? 'contactado' : l.stage}); return c;
}
function broadcastDlg(list){
  const ok = list.filter(l => l.consent && !l.optOut);
  if (!ok.length){ toast('Nenhum destes contactos aceitou receber mensagens.'); return; }
  const f = S.fairs.filter(x => (x.end || x.start) >= today()).sort((a, b) => a.start.localeCompare(b.start))[0];
  const msg = `Olá! Daqui é a Serras3D 🎄 ${f ? `Vamos estar na ${f.name}${f.place ? ' (' + f.place + ')' : ''} a ${fmtDate(f.start)}${f.end && f.end !== f.start ? ' – ' + fmtDate(f.end) : ''}. ` : ''}Temos artigos novos feitos por nós em impressão 3D. Até breve!\n\nSe não quiser receber mais mensagens, responda "SAIR".`;
  const emails = ok.filter(l => l.email).map(l => l.email), wa = ok.filter(l => l.phone);
  openDlg(`Mensagem para ${ok.length} contacto${ok.length === 1 ? '' : 's'}`, `<p style="margin:0">Só aparecem os contactos que deram consentimento e não pediram para sair (${list.length - ok.length} excluído${list.length - ok.length === 1 ? '' : 's'}).</p>
    ${F('bc-msg', 'Mensagem', `<textarea id="bc-msg" style="min-height:140px">${esc(msg)}</textarea>`)}
    ${emails.length ? `<div class="actions" style="justify-content:flex-start"><button type="button" class="btn" data-act="bc-email">Email para ${emails.length} (em Bcc)</button><button type="button" class="btn ghost" data-act="bc-copy">Copiar mensagem</button></div>` : ''}
    ${wa.length ? `<h3>WhatsApp (um a um)</h3><ul class="alerts">${wa.map(l => `<li><div class="txt">${esc(l.company || l.name)}<small>${esc(l.phone)}${l.lastMsgAt ? ' · última mensagem a ' + fmtDate(l.lastMsgAt.slice(0, 10)) : ''}</small></div><button type="button" class="btn sm" data-act="bc-wa" data-id="${l.id}">Enviar</button></li>`).join('')}</ul>` : ''}`,
  {submit:''});
  broadcastDlg.list = ok;
}
function vLeads(kind){
  const all = S.leads.filter(l => (l.kind || 'pessoa') === kind);
  const fl = st.leadFair || '', list = all.filter(l => !fl || l.fairId === fl).sort((a, b) => kind === 'empresa' ? ((a.nextDate || '9') .localeCompare(b.nextDate || '9')) : (b.createdAt || '').localeCompare(a.createdAt || ''));
  if (kind === 'empresa'){
    const by = Object.keys(STAGES).map(k => [k, all.filter(l => (l.stage || 'a_contactar') === k).length]);
    return `<div class="actions" style="margin-bottom:12px"><button class="btn primary" data-act="new-lead" data-v="empresa">Nova empresa</button></div>
      <div class="chips">${by.map(([k, n]) => `<span class="pill ${STAGES[k][1]}">${STAGES[k][0]}: ${n}</span>`).join(' ')}</div>
      ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Empresa</th><th>Contacto</th><th>Ideia</th><th>Estado</th><th>Próximo contacto</th><th></th></tr></thead><tbody>
        ${list.map(l => { const [t, c] = STAGES[l.stage || 'a_contactar']; const late = l.nextDate && l.nextDate <= today() && !['ganho', 'perdido'].includes(l.stage); return `<tr class="click" data-act="edit-lead" data-id="${l.id}"><td><b>${esc(l.company || '—')}</b></td><td>${esc(l.name || '')}<br><small class="muted">${esc([l.phone, l.email].filter(Boolean).join(' · '))}</small></td><td>${esc(l.interest || '')}</td><td><span class="pill ${c}">${t}</span></td><td class="${late ? 'neg-txt' : ''}">${l.nextDate ? fmtDate(l.nextDate) : '—'}${l.nextAction ? `<br><small class="muted">${esc(l.nextAction)}</small>` : ''}</td><td class="r"><button class="btn ghost sm" data-act="lead-quote" data-id="${l.id}">Orçamento</button></td></tr>`; }).join('')}
      </tbody></table></div>` : '<div class="empty">Ainda não há empresas. Registe aqui as empresas a quem quer propor brindes (Natal, eventos, ofertas a clientes).</div>'}`;
  }
  return `<div class="actions" style="margin-bottom:12px"><button class="btn primary" data-act="new-lead" data-v="pessoa">Novo interessado</button>${list.length ? `<button class="btn" data-act="broadcast">Mensagem a todos${fl ? ' desta feira' : ''}</button>` : ''}</div>
    ${S.fairs.length ? `<div class="chips"><button class="chip" data-act="filter" data-k="leadFair" data-v="" aria-pressed="${!fl}">Todas as feiras</button>${S.fairs.filter(f => all.some(l => l.fairId === f.id)).map(f => `<button class="chip" data-act="filter" data-k="leadFair" data-v="${f.id}" aria-pressed="${fl === f.id}">${esc(f.name)}</button>`).join('')}</div>` : ''}
    ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nome</th><th>Contacto</th><th>Interesse</th><th>Origem</th><th>Consentimento</th><th></th></tr></thead><tbody>
      ${list.map(l => `<tr class="click" data-act="edit-lead" data-id="${l.id}"><td><b>${esc(l.name)}</b>${l.clientId ? ' <span class="pill ok">cliente</span>' : ''}</td><td>${esc([l.phone, l.email].filter(Boolean).join(' · '))}</td><td>${esc(l.interest || '')}</td><td>${esc(l.source || '')}${l.fairId ? `<br><small class="muted">${esc((S.fairs.find(f => f.id === l.fairId) || {}).name || '')}</small>` : ''}</td><td>${l.optOut ? '<span class="pill bad">Saiu</span>' : l.consent ? `<span class="pill ok">Sim</span> <small class="muted">${fmtDate((l.consentAt || '').slice(0, 10))}</small>` : '<span class="pill">Não</span>'}</td><td></td></tr>`).join('')}
    </tbody></table></div><p class="hint muted" style="margin:0">Só envie mensagens a quem deu consentimento (RGPD). Se alguém pedir para sair, abra o contacto e carregue em "Pediu para sair".</p>` : '<div class="empty">Ainda não há interessados. Na venda rápida, use o botão "Interessado" para registar contactos na feira.</div>'}`;
}

/* ---------- origem dos clientes ---------- */
function sourcesPanel(){
  const per = st.profPer || 'ano', t = today(), from = per === 'mes' ? t.slice(0, 7) + '-01' : per === '3m' ? addDaysStr(t, -91) : per === 'ano' ? t.slice(0, 4) + '-01-01' : '';
  const g = {};
  S.orders.filter(o => !isInternal(o) && o.closed !== 'cancelada' && (!from || (o.date || '') >= from)).forEach(o => {
    const c = S.clients.find(x => x.id === o.clientId), k = (c && c.source) || (o.source === 'feira' ? 'Feira' : o.source === 'consignacao' ? 'Loja / revendedor' : 'Não indicada'), pf = orderProfit(o);
    const r = g[k] = g[k] || {cl:new Set(), n:0, rev:0, profit:0}; if (o.clientId) r.cl.add(o.clientId); r.n++; r.rev += pf.revenue; r.profit += pf.profit; });
  const rows = Object.entries(g).sort((a, b) => b[1].profit - a[1].profit); if (!rows.length) return '';
  return `<section class="panel"><div class="panel-h"><h2>Encomendas por origem do cliente</h2><span class="muted">${PROF_PER[per]}</span></div><div class="tbl-wrap"><table><thead><tr><th>Origem</th><th class="r">Clientes</th><th class="r">Encomendas</th><th class="r">Faturado s/ IVA</th><th class="r">Lucro</th><th class="r">Lucro/encomenda</th></tr></thead><tbody>
    ${rows.map(([k, r]) => `<tr><td>${esc(k)}</td><td class="r num">${r.cl.size}</td><td class="r num">${r.n}</td><td class="r num">${eur(r.rev)}</td><td class="r num ${r.profit < 0 ? 'neg-txt' : ''}"><b>${eur(r.profit)}</b></td><td class="r num">${eur(r.profit / r.n)}</td></tr>`).join('')}
  </tbody></table></div><p class="hint muted" style="margin:0">Indique a origem na ficha de cada cliente (Clientes → Editar dados).</p></section>`;
}

/* ---------- revendedores e consignação ---------- */
// cliente: reseller (bool), resaleDisc (%). consignação: {id, clientId, date, kind:'entrega'|'acerto', lines:[{partId, variantId, variantName, desc, qty, sold, returned, price, cost}], orderId, note}
const resaleDisc = cid => { const c = S.clients.find(x => x.id === cid); return c && c.reseller ? +c.resaleDisc || 0 : 0; };
function consignBalance(cid){
  const b = {};
  S.consign.filter(c => !cid || c.clientId === cid).forEach(c => c.lines.forEach(l => {
    const k = (cid ? '' : c.clientId + '#') + l.partId + '|' + (l.variantId || ''), r = b[k] = b[k] || {clientId:c.clientId, partId:l.partId, variantId:l.variantId || '', variantName:l.variantName || '', desc:l.desc, left:0, price:l.price, cost:l.cost};
    if (c.kind === 'entrega'){ r.left += +l.qty || 0; r.price = l.price; r.cost = l.cost; } else r.left -= (+l.sold || 0) + (+l.returned || 0); }));
  return Object.values(b).filter(r => r.left > 0);
}
const consignQty = (pid, vid = '') => consignBalance('').filter(r => r.partId === pid && r.variantId === (vid || '')).reduce((a, r) => a + r.left, 0);
function consignDeliverDlg(c){
  const rows = stockRows().filter(r => r.qty > 0), d = +c.resaleDisc || 0;
  if (!rows.length){ toast('Não há artigos prontos em stock para deixar.'); return; }
  openDlg(`Deixar à consignação · ${c.name}`, `<p style="margin:0">Os artigos saem do seu stock e passam a contar como "na loja". Preço de revenda = preço de venda − ${num(d)}% (pode mudar).</p>
    <div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Em stock</th><th style="width:100px">Deixar</th><th style="width:120px">Preço revenda (€)</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td>${esc(r.name)}</td><td class="r num">${r.qty}</td><td>${inp('cd-q-' + i, 0, 'number', `min="0" max="${r.qty}" step="1" data-cd="${r.p.id}|${r.vid}"`)}</td><td>${inp('cd-p-' + i, r2(partPrice(r.p) * (1 - d / 100)), 'number', 'min="0" step="0.05"')}</td></tr>`).join('')}
    </tbody></table></div>${F('cd-note', 'Nota', inp('cd-note', '', 'text', 'placeholder="ex.: guia de remessa nº…"'))}`,
  {wide:true, submit:'Registar entrega', handler: async () => {
    const lines = []; rows.forEach((r, i) => { const q = Math.max(0, Math.round(numv('cd-q-' + i))); if (q) lines.push({partId:r.p.id, variantId:r.vid, variantName:r.vname, desc:r.name, qty:Math.min(q, r.qty), price:r2(numv('cd-p-' + i)), cost:r2(unitCostOf(r.p))}); });
    if (!lines.length){ toast('Indique as quantidades.'); return; }
    const rec = {id:uid(), clientId:c.id, date:today(), kind:'entrega', lines, note:val('cd-note').trim()};
    await put('consign', rec);
    for (const l of lines) await stockMove({partId:l.partId, variantId:l.variantId, variantName:l.variantName, qty:-l.qty, kind:'consignacao', ref:c.name, refId:rec.id});
    closeDlg(); toast(`${lines.reduce((a, l) => a + l.qty, 0)} artigos deixados em ${c.name}.`); clientCard(S.clients.find(x => x.id === c.id));
  }});
}
function consignSettleDlg(c){
  const rows = consignBalance(c.id); if (!rows.length){ toast('Esta loja não tem artigos à consignação.'); return; }
  openDlg(`Acerto da consignação · ${c.name}`, `<p style="margin:0">Indique quantos a loja vendeu (cria uma encomenda já entregue, por pagar, com o valor de revenda) e quantos devolveu (voltam ao seu stock).</p>
    <div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Na loja</th><th class="r">Preço revenda</th><th style="width:90px">Vendidos</th><th style="width:90px">Devolvidos</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td>${esc(r.desc)}</td><td class="r num">${r.left}</td><td class="r num">${eur(r.price)}</td><td>${inp('cs-s-' + i, 0, 'number', `min="0" max="${r.left}" step="1"`)}</td><td>${inp('cs-r-' + i, 0, 'number', `min="0" max="${r.left}" step="1"`)}</td></tr>`).join('')}
    </tbody></table></div><p class="muted" id="cs-out" style="margin:0"></p>`,
  {wide:true, submit:'Registar acerto', input: () => { const v = rows.reduce((a, r, i) => a + Math.max(0, numv('cs-s-' + i)) * r.price, 0); $('#cs-out').textContent = `A receber: ${eur(v)}`; }, handler: async () => {
    const lines = rows.map((r, i) => ({...r, sold:Math.max(0, Math.round(numv('cs-s-' + i))), returned:Math.max(0, Math.round(numv('cs-r-' + i)))})).filter(l => l.sold || l.returned);
    if (!lines.length){ toast('Indique vendidos ou devolvidos.'); return; }
    if (lines.some(l => l.sold + l.returned > l.left)){ toast('Há linhas com mais artigos do que os que estão na loja.'); return; }
    const rec = {id:uid(), clientId:c.id, date:today(), kind:'acerto', lines:lines.map(l => ({partId:l.partId, variantId:l.variantId, variantName:l.variantName, desc:l.desc, sold:l.sold, returned:l.returned, price:l.price, cost:l.cost}))};
    const sold = lines.filter(l => l.sold);
    if (sold.length){
      const s = settings(), items = sold.map(l => { const p = S.parts.find(x => x.id === l.partId); const it = {...(p ? expandArt(p) : {kind:'artigo', desc:l.desc, comps:[], mats:[], steps:[], costs:[]}), id:uid(), qty:l.sold, disc:0, fixedPrice:l.price}; const v = p && l.variantId ? variantsOf(p).find(x => x.id === l.variantId) : null; if (v) it.variant = {id:v.id, name:v.name, note:v.note || ''}; return it; });
      const o = orderFromQuote({id:'', number:'', clientId:c.id, client:c.name, items, deliveryDays:0, notes:'', vatMode:'incl', vat:true, failure:s.failure, margin:s.margin, laborRate:s.labor, printerId:(S.printers[0] || {}).id, payAdj:0});
      const cost = sold.reduce((a, l) => a + l.cost * l.sold, 0);
      Object.assign(o, {source:'consignacao', closed:'entregue', deliveredAt:today(), fromStock:Object.fromEntries(o.items.map(it => [it.id, it.qty])), plannedCost:r2(cost), plannedProfit:r2(o.net - cost), notes:'Acerto de consignação de ' + fmtDate(today()), packs:[]});
      await put('orders', o); rec.orderId = o.id; S.orders.some(x => x.id === o.id) || S.orders.push(o);
    }
    await put('consign', rec);
    for (const l of lines.filter(l => l.returned)) await stockMove({partId:l.partId, variantId:l.variantId, variantName:l.variantName, qty:l.returned, kind:'devolucao', ref:c.name, refId:rec.id});
    closeDlg(); toast(`Acerto registado${sold.length ? ': criada a encomenda a receber' : ''}.`); clientCard(S.clients.find(x => x.id === c.id));
  }});
}
function consignHtml(c){
  if (!c.reseller) return '';
  const b = consignBalance(c.id), hist = S.consign.filter(x => x.clientId === c.id).sort((a, b2) => (b2.date || '').localeCompare(a.date || '')).slice(0, 8);
  const val0 = b.reduce((a, r) => a + r.left * r.price, 0);
  return `<h3>Consignação <small class="muted">(revenda −${num(+c.resaleDisc || 0)}%)</small></h3>
    ${b.length ? `<div class="tbl-wrap"><table><thead><tr><th>Artigo na loja</th><th class="r">Unid.</th><th class="r">Preço revenda</th></tr></thead><tbody>${b.map(r => `<tr><td>${esc(r.desc)}</td><td class="r num">${r.left}</td><td class="r num">${eur(r.price)}</td></tr>`).join('')}</tbody></table></div><p class="muted" style="margin:0">Valor na loja: ${eur(val0)}</p>` : '<p class="muted" style="margin:0">Sem artigos na loja.</p>'}
    <div class="actions" style="justify-content:flex-start"><button type="button" class="btn sm" data-act="consign-deliver" data-id="${c.id}">Deixar artigos</button>${b.length ? `<button type="button" class="btn sm primary" data-act="consign-settle" data-id="${c.id}">Fazer acerto</button>` : ''}</div>
    ${hist.length ? `<ul class="alerts">${hist.map(h => `<li><span class="pill ${h.kind === 'entrega' ? 'info' : 'ok'}">${h.kind === 'entrega' ? 'Entrega' : 'Acerto'}</span><div class="txt">${fmtDate(h.date)}<small>${h.lines.map(l => h.kind === 'entrega' ? `${l.qty} × ${esc(l.desc)}` : `${esc(l.desc)}: ${l.sold} vendidos, ${l.returned} devolvidos`).join(' · ')}</small></div></li>`).join('')}</ul>` : ''}`;
}

/* ---------- calendário de campanhas ---------- */
function easter(y){ const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = (h + l - 7 * m + 114) % 31 + 1; return ymd(new Date(y, mo - 1, da, 12)); }
const nthDow = (y, m, dow, n) => { const d = new Date(y, m - 1, 1, 12); while (d.getDay() !== dow) d.setDate(d.getDate() + 1); d.setDate(d.getDate() + 7 * (n - 1)); return ymd(d); };
function campaignsOf(y){
  const p = (m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const thanks = nthDow(y, 11, 4, 4), bf = addDaysStr(thanks, 1);
  const base = [['namorados', 'Dia dos Namorados', p(2, 14)], ['carnaval', 'Carnaval', addDaysStr(easter(y), -47)], ['pai', 'Dia do Pai', p(3, 19)], ['pascoa', 'Páscoa', easter(y)], ['mae', 'Dia da Mãe', nthDow(y, 5, 0, 1)], ['crianca', 'Dia da Criança', p(6, 1)], ['santos', 'Santos Populares', p(6, 13)], ['avos', 'Dia dos Avós', p(7, 26)], ['aulas', 'Regresso às aulas', p(9, 15)], ['halloween', 'Halloween', p(10, 31)], ['blackfriday', 'Black Friday', bf], ['natal', 'Natal', p(12, 25)]];
  const s = settings(), off = new Set(s.campOff || []);
  return base.filter(c => !off.has(c[0])).map(([id, name, date]) => ({id, name, date})).concat((s.campaigns || []).filter(c => c.name && /^\d\d-\d\d$/.test(c.md || '')).map(c => ({id:'c_' + c.name, name:c.name, date:`${y}-${c.md}`, custom:true})));
}
function upcomingCampaigns(days = 120){
  const y = +today().slice(0, 4), t = today(), lim = addDaysStr(t, days);
  return campaignsOf(y).concat(campaignsOf(y + 1)).filter(c => c.date >= t && c.date <= lim).sort((a, b) => a.date.localeCompare(b.date));
}
// o que vendeu nas 4 semanas antes da mesma data do ano passado (encomendas e vendas rápidas)
function campaignHistory(c){
  const ly = (+c.date.slice(0, 4) - 1) + c.date.slice(4), from = addDaysStr(ly, -28), to = addDaysStr(ly, 2), by = {};
  S.orders.filter(o => !isInternal(o) && o.closed !== 'cancelada' && o.date >= from && o.date <= to).forEach(o => (o.items || []).forEach(it => { const k = it.desc; by[k] = (by[k] || 0) + (+it.qty || 0); }));
  S.sales.filter(x => x.date >= from && x.date <= to).forEach(x => x.lines.forEach(l => { by[l.desc] = (by[l.desc] || 0) + l.qty; }));
  return Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5);
}
function campaignsHtml(n = 4){
  const lead = +(settings().campLead ?? 30), list = upcomingCampaigns(150).slice(0, n);
  if (!list.length) return '<p class="muted" style="margin:0">Sem campanhas nos próximos meses.</p>';
  return `<ul class="alerts">${list.map(c => { const d = Math.round((new Date(c.date + 'T12:00') - new Date(today() + 'T12:00')) / 864e5), h = campaignHistory(c), soon = d <= lead;
    return `<li><span class="pill ${soon ? 'warn' : 'info'}">${d === 0 ? 'hoje' : d + ' dias'}</span><div class="txt">${esc(c.name)} · ${fmtDate(c.date)}<small>${h.length ? 'No ano passado: ' + h.map(([k, q]) => `${q} × ${esc(k)}`).join(', ') : soon ? 'Altura de preparar artigos, fotografias e publicações.' : 'Sem vendas registadas nesta altura no ano passado.'}</small></div></li>`; }).join('')}</ul>`;
}

/* ---------- brindes para empresas (no orçamento) ---------- */
// q.corp {on, text, logo, tiers:[{qty, disc}]}
const parseTiers = t => String(t || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean).map(x => { const [a, b] = x.split(':'); return {qty:Math.max(1, Math.round(+a || 0)), disc:Math.max(0, Math.min(90, +(b || 0) || 0))}; }).filter(x => x.qty > 0).slice(0, 6);
const tiersText = ts => (ts || []).map(t => t.disc ? `${t.qty}:${t.disc}` : `${t.qty}`).join(', ');
function tierTable(q){
  const ts = (q.corp && q.corp.on && q.corp.tiers) || []; if (!ts.length || !(q.items || []).length) return [];
  const base = (q.items || []).reduce((a, it) => a + (+it.qty || 0), 0) || 1;
  return ts.map(t => { const k = t.qty / base; const qq = {...q, items:(q.items || []).map(it => ({...it, qty:Math.max(1, Math.round((+it.qty || 0) * k)), disc:Math.max(+it.disc || 0, t.disc)})), shipping:0, urgPct:0, extras:0, laborH:q.laborH};
    const c = calcQuote(qq), n = qq.items.reduce((a, it) => a + it.qty, 0); return {qty:n, disc:t.disc, unit:r2(c.lines.reduce((a, l) => a + l.net, 0) / n), total:r2(c.total)}; });
}
function corpBox(q){
  const c = q.corp || {};
  return `<details class="corp" ${c.on ? 'open' : ''}><summary>Brinde para empresa (logótipo do cliente e preços por quantidade)</summary>
    <label class="check"><input type="checkbox" id="q-corp" ${c.on ? 'checked' : ''}> Orçamento de brinde personalizado</label>
    ${F('q-corp-text', 'Personalização', inp('q-corp-text', c.text || '', 'text', 'placeholder="ex.: logótipo gravado em relevo, cor da marca, embalagem individual"'))}
    ${F('q-corp-tiers', 'Mostrar preços para as quantidades (com desconto %)', inp('q-corp-tiers', tiersText(c.tiers), 'text', 'placeholder="ex.: 25, 50:5, 100:10, 250:15"') + '<span class="hint">Cada valor é uma quantidade total; ":5" aplica 5% de desconto. Aparece ao cliente como tabela de preços.</span>')}
    ${imgPicker('qc', c.logo || '', '')}</details>`;
}
const readCorp = () => $('#q-corp') ? {on:$('#q-corp').checked, text:val('q-corp-text').trim(), tiers:parseTiers(val('q-corp-tiers')), logo:IMGV.qc || ''} : undefined;

/* ---------- origem e licença dos modelos ---------- */
const LICENSES = {
  proprio:['Modelo próprio', true], comprado:['Comprado com licença comercial', true], cc0:['CC0 (domínio público)', true], 'cc-by':['CC BY (atribuição)', true, 'atribuir'], 'cc-by-sa':['CC BY-SA', true, 'atribuir'], 'cc-by-nd':['CC BY-ND (sem alterações)', true, 'atribuir'],
  'cc-by-nc':['CC BY-NC (não comercial)', false], 'cc-by-nc-sa':['CC BY-NC-SA (não comercial)', false], 'cc-by-nc-nd':['CC BY-NC-ND (não comercial)', false], pessoal:['Só uso pessoal (Standard Digital File License, etc.)', false], gpl:['GPL / outra licença livre', true, 'atribuir'], desconhecida:['Não sei', null]};
const MSOURCES = ['Feito por mim', 'Printables', 'MakerWorld', 'Thingiverse', 'Cults3D', 'MyMiniFactory', 'Etsy / loja', 'Encomenda do cliente', 'Outro'];
function modelBox(px, m = {}){
  return `<details class="mlic" ${m.license ? '' : ''}><summary>Origem e licença do modelo 3D ${m.license ? `<span class="pill ${LICENSES[m.license] && LICENSES[m.license][1] === false ? 'bad' : LICENSES[m.license] && LICENSES[m.license][1] ? 'ok' : 'warn'}">${esc((LICENSES[m.license] || ['?'])[0])}</span>` : '<span class="pill warn">por indicar</span>'}</summary>
    <div class="row">${F(px + '-msrc', 'Origem', sel(px + '-msrc', [['', '—'], ...MSOURCES.map(x => [x, x])], m.source || ''))}${F(px + '-mlic', 'Licença', sel(px + '-mlic', [['', '—'], ...Object.entries(LICENSES).map(([k, [l]]) => [k, l])], m.license || ''))}</div>
    <div class="row">${F(px + '-murl', 'Link do modelo', inp(px + '-murl', m.url || '', 'url', 'placeholder="https://…"'))}${F(px + '-mauth', 'Autor', inp(px + '-mauth', m.author || '', 'text'))}</div>
    <span class="hint">Modelos "não comercial" ou "uso pessoal" não podem ser vendidos sem autorização do autor (ou uma licença comercial). As licenças CC BY pedem que indique o autor.</span></details>`;
}
const readModel = px => $('#' + px + '-mlic') ? {source:val(px + '-msrc'), license:val(px + '-mlic'), url:val(px + '-murl').trim(), author:val(px + '-mauth').trim()} : undefined;
// licença efetiva de um artigo: a pior entre o próprio artigo e as peças
function licenseState(p){
  const list = [p, ...(isArt(p) ? (p.comps || []).map(c => S.parts.find(x => x.id === c.partId)).filter(Boolean) : [])];
  const bad = list.filter(x => x.model && LICENSES[x.model.license] && LICENSES[x.model.license][1] === false);
  const unknown = list.filter(x => !x.model || !x.model.license || x.model.license === 'desconhecida');
  const attrib = list.filter(x => x.model && LICENSES[x.model.license] && LICENSES[x.model.license][2] === 'atribuir');
  return {bad, unknown, attrib, ok:!bad.length && !unknown.length};
}
const forSale = p => hasFixed(p) || stockAny(p.id) || S.sales.some(x => x.lines.some(l => l.partId === p.id)) || S.orders.some(o => !o.closed && (o.items || []).some(it => it.partId === p.id));

/* ---------- definições de impressão por peça ---------- */
const PRINT_F = [['profile', 'Perfil do slicer', 'text', 'ex.: 0.20mm Standard @BBL A1'], ['layer', 'Altura de camada (mm)', 'number', '0.2'], ['nozzle', 'Bico (mm)', 'number', '0.4'], ['infill', 'Enchimento (%)', 'number', '15'], ['walls', 'Paredes', 'number', '2'], ['tNozzle', 'Temp. bico (°C)', 'number', ''], ['tBed', 'Temp. base (°C)', 'number', ''], ['supports', 'Suportes', 'text', 'ex.: árvore, só na base'], ['adhesion', 'Aderência', 'text', 'ex.: brim 5 mm, cola'], ['plate', 'Placa / posição', 'text', 'ex.: PEI texturada, deitada']];
function printBox(px, pr = {}, src = {}){
  const v = k => pr[k] ?? (k === 'layer' ? src.layer : k === 'nozzle' ? src.nozzle : '') ?? '';
  return `<details class="pset"><summary>Definições de impressão ${Object.values(pr).some(x => x !== '' && x != null) ? '<span class="pill ok">guardadas</span>' : ''}</summary>
    <div class="row">${PRINT_F.slice(0, 5).map(([k, l, t, ph]) => F(`${px}-pr-${k}`, l, inp(`${px}-pr-${k}`, v(k) ?? '', t, `${t === 'number' ? 'step="any" min="0"' : ''} placeholder="${esc(ph)}"`))).join('')}</div>
    <div class="row">${PRINT_F.slice(5).map(([k, l, t, ph]) => F(`${px}-pr-${k}`, l, inp(`${px}-pr-${k}`, v(k) ?? '', t, `${t === 'number' ? 'step="any" min="0"' : ''} placeholder="${esc(ph)}"`))).join('')}</div>
    ${F(`${px}-pr-notes`, 'Notas para imprimir igual', `<textarea id="${px}-pr-notes" placeholder="ex.: ironing no topo, pausa na camada 34 para trocar de cor">${esc(pr.notes || '')}</textarea>`)}</details>`;
}
const readPrint = px => { if (!$(`#${px}-pr-profile`)) return undefined; const o = {}; PRINT_F.forEach(([k, , t]) => { const x = val(`${px}-pr-${k}`).trim(); if (x !== '') o[k] = t === 'number' ? +x : x; }); const n = val(`${px}-pr-notes`).trim(); if (n) o.notes = n; return o; };
const printSummary = p => { const pr = p && p.print || {}; const bits = [pr.profile, pr.layer ? pr.layer + ' mm' : '', pr.nozzle ? 'bico ' + pr.nozzle : '', pr.infill != null && pr.infill !== '' ? pr.infill + '% enchimento' : '', pr.walls ? pr.walls + ' paredes' : '', pr.tNozzle ? pr.tNozzle + '/' + (pr.tBed || '–') + ' °C' : '', pr.supports ? 'suportes: ' + pr.supports : '', pr.adhesion, pr.plate].filter(Boolean); return {text:bits.join(' · '), notes:pr.notes || ''}; };
function printInfoHtml(partId){
  const p = S.parts.find(x => x.id === partId); if (!p) return '';
  const s = printSummary(p); if (!s.text && !s.notes) return '';
  return `<div class="pinfo"><b>Definições de impressão</b>${s.text ? `<span>${esc(s.text)}</span>` : ''}${s.notes ? `<small>${esc(s.notes)}</small>` : ''}</div>`;
}

/* ---------- secagem do filamento ---------- */
const DRY_DEF = ['PETG', 'TPU', 'PA', 'Nylon', 'PC', 'ASA', 'PVA', 'PLA-CF', 'PETG-CF'];
const dryMats = () => (settings().dryMats || DRY_DEF).map(x => String(x).toUpperCase());
const needsDry = sp => { if (!sp) return false; const m = String(sp.material || '').toUpperCase(); if (!dryMats().some(x => m === x || m.startsWith(x))) return false; const days = +(settings().dryDays ?? 10); return !sp.driedAt || Math.round((new Date(today() + 'T12:00') - new Date(sp.driedAt + 'T12:00')) / 864e5) > days; };
const dryText = sp => sp && sp.driedAt ? `seca a ${fmtDate(sp.driedAt)}` : 'nunca seca';
// bobines a usar nas próximas 48 h (impressões planeadas) que precisam de secar
function dryDue(){
  const lim = Date.now() + 48 * 3600e3, out = {};
  S.plan.filter(p => p.status === 'planeada' && p.start && new Date(p.start).getTime() < lim).forEach(p => filsOf(p).forEach(f => { const id = (f.spoolId || (String(f.mat || '').startsWith('s:') ? f.mat.slice(2) : '')); const sp = S.spools.find(x => x.id === id); if (sp && needsDry(sp)){ out[sp.id] = out[sp.id] || {sp, plans:[]}; out[sp.id].plans.push(p); } }));
  return Object.values(out);
}

/* ---------- portes automáticos ---------- */
// settings.shipRates [{name, maxG, price}], settings.packG (embalagem)
const SHIP_DEF = [{name:'Até 100 g', maxG:100, price:1.5}, {name:'Até 500 g', maxG:500, price:3.5}, {name:'Até 1 kg', maxG:1000, price:4.5}, {name:'Até 2 kg', maxG:2000, price:5.5}, {name:'Até 5 kg', maxG:5000, price:8}];
const shipRates = () => (settings().shipRates && settings().shipRates.length ? settings().shipRates : SHIP_DEF).slice().sort((a, b) => a.maxG - b.maxG);
function quoteWeight(q){
  const g = (q.items || []).reduce((a, it) => a + (isArt(it) ? artTotals(it).g : sumG(filsOf(it)) + purgeOf(it) * 0) * (+it.qty || 0), 0);
  return Math.round((g || 0) + +(settings().packG ?? 150));
}
function shipSuggest(q){ const g = quoteWeight(q), r = shipRates().find(x => g <= x.maxG); return {g, rate:r || null}; }
function shipRatesEditor(list){
  const row = (x = {}) => { const r = uid(); return `<div class="srow sr-row" data-r="${r}">${F('sr-n-' + r, 'Escalão', inp('sr-n-' + r, x.name || '', 'text', 'placeholder="ex.: Correio registado até 500 g"'))}${F('sr-g-' + r, 'Até (g)', inp('sr-g-' + r, x.maxG ?? '', 'number', 'min="1" step="1"'))}${F('sr-p-' + r, 'Preço (€, com IVA)', inp('sr-p-' + r, x.price ?? '', 'number', 'min="0" step="0.05"'))}<button type="button" class="btn ghost" data-act="rm-srow" aria-label="Remover">✕</button></div>`; };
  shipRatesEditor.row = row;
  return `<div class="items" id="sr-list">${(list && list.length ? list : SHIP_DEF).map(row).join('')}</div><div class="srow-add"><button type="button" class="btn sm" data-act="add-sr">Adicionar escalão</button></div>`;
}
const readShipRates = () => [...document.querySelectorAll('#sr-list .sr-row')].map(r => ({name:val('sr-n-' + r.dataset.r).trim(), maxG:Math.round(numv('sr-g-' + r.dataset.r)), price:r2(numv('sr-p-' + r.dataset.r))})).filter(x => x.maxG > 0);

/* ---------- reclamações e reparações ---------- */
// reclamação: {id, number REC-AAAA-NNN, date, orderId, clientId, partIds[], items (texto), kind, desc, action, refund, cost, repairOrderId, status 'aberta'|'resolvida', resolvedAt, notes}
const CKIND = {partida:'Chegou partida', defeito:'Defeito de impressão', erro:'Erro na encomenda (cor, tamanho…)', durou:'Partiu-se com o uso', outro:'Outro'};
const CACT = {reimprimir:'Reimprimir / substituir', reparar:'Reparar', reembolso:'Reembolsar', desconto:'Desconto numa próxima compra', nada:'Sem custo para nós'};
const repairCost = cl => { const o = cl.repairOrderId && S.orders.find(x => x.id === cl.repairOrderId); if (!o) return 0; const r = orderResult(o); return r.nJobs ? r.cost : +o.plannedCost || 0; };
const claimCost = cl => (+cl.cost || 0) + (+cl.refund || 0) + repairCost(cl);
function claimForm(cl, orderId){
  const isNew = !cl, o0 = S.orders.find(o => o.id === (cl ? cl.orderId : orderId));
  cl = cl ? cp(cl) : {id:uid(), number:nextNumber(S.claims, 'REC'), date:today(), orderId:orderId || '', clientId:o0 ? o0.clientId : '', partIds:[], kind:'partida', desc:'', action:'reimprimir', refund:0, cost:0, status:'aberta', notes:''};
  const o = S.orders.find(x => x.id === cl.orderId);
  const arts = o ? (o.items || []) : [];
  openDlg(isNew ? 'Nova reclamação' : `Reclamação ${cl.number}`, `
    ${o ? `<p style="margin:0">Encomenda <b class="mono">${esc(o.number)}</b> · ${esc(clientName(o) || 'sem cliente')} · entregue ${o.deliveredAt ? fmtDate(o.deliveredAt) : '—'}</p>` : `<div class="row">${F('cl-order', 'Encomenda', sel('cl-order', [['', '— sem encomenda —'], ...S.orders.filter(x => !isInternal(x)).sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 60).map(x => [x.id, `${x.number} · ${clientName(x) || ''}`])], cl.orderId))}</div>`}
    ${arts.length ? `<div class="field"><label>Artigos com problema</label><div class="lb-list">${arts.map(it => `<label class="check"><input type="checkbox" data-clp="${esc(it.partId || '')}" data-cli="${it.id}" ${(cl.items || []).some(x => x.id === it.id) ? 'checked' : ''}> ${esc(it.desc)} <span class="muted">(${it.qty})</span></label>`).join('')}</div></div>` : ''}
    <div class="row">${F('cl-date', 'Data', inp('cl-date', cl.date, 'date'))}${F('cl-kind', 'Problema', sel('cl-kind', Object.entries(CKIND), cl.kind))}${F('cl-action', 'Solução', sel('cl-action', Object.entries(CACT), cl.action))}</div>
    ${F('cl-desc', 'O que aconteceu', `<textarea id="cl-desc">${esc(cl.desc)}</textarea>`)}
    <div class="row">${F('cl-refund', 'Reembolso / desconto (€)', inp('cl-refund', cl.refund || 0, 'number', 'min="0" step="0.01"'))}${F('cl-cost', 'Outros custos (€: portes, materiais…)', inp('cl-cost', cl.cost || 0, 'number', 'min="0" step="0.01"'))}${F('cl-status', 'Estado', sel('cl-status', [['aberta', 'Aberta'], ['resolvida', 'Resolvida']], cl.status))}</div>
    ${cl.repairOrderId ? `<p class="hint" style="margin:0">Reimpressão: <button type="button" class="linkbtn" data-act="edit-order" data-id="${cl.repairOrderId}">${esc((S.orders.find(x => x.id === cl.repairOrderId) || {}).number || 'ordem')}</button> · custo ${eur(repairCost(cl))}</p>` : ''}
    ${!isNew ? `<p style="margin:0">Custo total da reclamação: <b>${eur(claimCost(cl))}</b></p>` : ''}`,
  {extra:`<div class="actions">${isNew ? '' : `<button type="button" class="btn danger" data-act="del" data-col="claims" data-id="${cl.id}">Eliminar</button>`}${!cl.repairOrderId && o ? `<button type="button" class="btn" data-act="claim-repair">Guardar e criar reimpressão</button>` : ''}</div>`,
   handler: async () => { await claimForm.save(); closeDlg(); toast('Reclamação guardada.'); render(); }});
  claimForm.save = async () => {
    const oid = $('#cl-order') ? val('cl-order') : cl.orderId, oo = S.orders.find(x => x.id === oid);
    const items = [...document.querySelectorAll('[data-cli]:checked')].map(i => { const it = (oo && oo.items || []).find(x => x.id === i.dataset.cli); return it ? {id:it.id, partId:it.partId || '', desc:it.desc, qty:+it.qty || 1} : null; }).filter(Boolean);
    const st0 = val('cl-status');
    const n = {...cl, orderId:oid, clientId:oo ? oo.clientId : cl.clientId, items, partIds:items.map(x => x.partId).filter(Boolean), date:val('cl-date'), kind:val('cl-kind'), action:val('cl-action'), desc:val('cl-desc').trim(), refund:numv('cl-refund'), cost:numv('cl-cost'), status:st0, resolvedAt:st0 === 'resolvida' ? (cl.resolvedAt || today()) : ''};
    await put('claims', n); cl = n; return n;
  };
}
async function claimRepair(){
  const cl = await claimForm.save(), o = S.orders.find(x => x.id === cl.orderId); if (!o) return;
  const ids = new Set((cl.items || []).map(x => x.id)), items = (o.items || []).filter(it => !ids.size || ids.has(it.id)).map(it => ({...cp(it), id:uid(), stepsDone:{}}));
  const r = {...cp(o), id:uid(), number:nextNumber(S.orders.filter(x => x.repair), 'REP'), repair:cl.id, quoteId:'', quoteNumber:'', date:today(), due:addBusinessDays(today(), 3), closed:'', deliveredAt:'', total:0, net:0, payments:[], payAdj:0, fromStock:{}, stockUses:[], asmUses:[], notices:[], share:undefined, ship:undefined, items,
    notes:`Reimpressão da reclamação ${cl.number} (encomenda ${o.number}).`, plannedCost:r2(items.reduce((a, it) => a + unitCostOf(S.parts.find(p => p.id === it.partId) || it) * (+it.qty || 1), 0))};
  r.plannedProfit = -r.plannedCost; delete r.share; delete r.ship;
  await put('orders', r); await put('claims', {...cl, repairOrderId:r.id});
  closeDlg(); toast(`Criada a reimpressão ${r.number}.`); orderForm(r);
}
function claimsPanel(){
  const open = S.claims.filter(c => c.status !== 'resolvida').sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  return `<section class="panel"><div class="panel-h"><h2>Reclamações ${open.length ? `<span class="pill warn">${open.length} aberta${open.length === 1 ? '' : 's'}</span>` : ''}</h2><button class="btn ghost sm" data-act="new-claim">Nova reclamação</button></div>
    ${S.claims.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nº</th><th>Data</th><th>Encomenda / cliente</th><th>Problema</th><th>Solução</th><th class="r">Custo</th><th>Estado</th></tr></thead><tbody>
    ${[...open, ...S.claims.filter(c => c.status === 'resolvida').sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 10)].map(c => { const o = S.orders.find(x => x.id === c.orderId); return `<tr class="click" data-act="edit-claim" data-id="${c.id}"><td class="mono">${esc(c.number)}</td><td>${fmtDate(c.date)}</td><td>${o ? esc(o.number) + ' · ' : ''}${esc(clientName(o || c) || '—')}<br><small class="muted">${esc((c.items || []).map(x => x.desc).join(', '))}</small></td><td>${esc(CKIND[c.kind] || c.kind)}</td><td>${esc(CACT[c.action] || c.action)}</td><td class="r num">${eur(claimCost(c))}</td><td><span class="pill ${c.status === 'resolvida' ? 'ok' : 'warn'}">${c.status === 'resolvida' ? 'Resolvida' : 'Aberta'}</span></td></tr>`; }).join('')}
    </tbody></table></div>` : '<p class="muted" style="margin:0">Sem reclamações. Para registar uma, abra a encomenda e use "Reclamação".</p>'}</section>`;
}
function claimsReport(){
  const per = st.profPer || 'ano', t = today(), from = per === 'mes' ? t.slice(0, 7) + '-01' : per === '3m' ? addDaysStr(t, -91) : per === 'ano' ? t.slice(0, 4) + '-01-01' : '';
  const cs = S.claims.filter(c => !from || c.date >= from); if (!cs.length) return '';
  const by = {}; cs.forEach(c => { const its = (c.items || []).length ? c.items : [{desc:'(sem artigo indicado)'}]; const share = claimCost(c) / its.length; its.forEach(it => { const k = it.desc.replace(/\s*\(.*\)$/, ''); const r = by[k] = by[k] || {n:0, cost:0, kinds:{}}; r.n++; r.cost += share; r.kinds[CKIND[c.kind] || c.kind] = (r.kinds[CKIND[c.kind] || c.kind] || 0) + 1; }); });
  return `<section class="panel"><div class="panel-h"><h2>Reclamações por artigo</h2><span class="muted">${PROF_PER[per]} · ${cs.length} reclamaç${cs.length === 1 ? 'ão' : 'ões'} · ${eur(cs.reduce((a, c) => a + claimCost(c), 0))}</span></div><div class="tbl-wrap"><table><thead><tr><th>Artigo</th><th class="r">Reclamações</th><th>Problemas</th><th class="r">Custo</th></tr></thead><tbody>
    ${Object.entries(by).sort((a, b) => b[1].cost - a[1].cost).map(([k, r]) => `<tr><td>${esc(k)}</td><td class="r num">${r.n}</td><td>${Object.entries(r.kinds).map(([x, n]) => `${esc(x)} (${n})`).join(', ')}</td><td class="r num">${eur(r.cost)}</td></tr>`).join('')}
  </tbody></table></div></section>`;
}

/* ---------- causas das falhas ---------- */
const FAIL_CAUSES = ['Descolou da base', 'Warping', 'Entupimento', 'Falta de filamento', 'Filamento húmido', 'Layer shift', 'Suportes / ponte', 'Erro no ficheiro / slicer', 'Falha de energia', 'Outro'];
function jobCostOf(j){
  const s = settings(), pr = S.printers.find(p => p.id === j.printerId) || {}, h = +j.hours || 0;
  const mat = usesOf(j).reduce((a, u) => a + u.grams / 1000 * spoolEurKg(S.spools.find(x => x.id === u.spoolId)), 0);
  return mat + h * ((+pr.watts || 0) / 1000 * (+s.kwh || 0) + (pr.life ? (+pr.price || 0) / +pr.life : 0));
}
function failPanel(jobs){
  const fs = jobs.filter(j => j.result === 'falha'); if (!fs.length) return '';
  const g = (key) => { const o = {}; fs.forEach(j => { const k = key(j) || 'Sem motivo'; const r = o[k] = o[k] || {n:0, g:0, h:0, eur:0}; r.n++; r.g += sumG(usesOf(j)); r.h += +j.hours || 0; r.eur += jobCostOf(j); }); return Object.entries(o).sort((a, b) => b[1].eur - a[1].eur); };
  const tbl = (title, rows) => `<div><h3>${title}</h3><div class="tbl-wrap"><table><thead><tr><th></th><th class="r">Falhas</th><th class="r">Filamento</th><th class="r">Horas</th><th class="r">Custo</th></tr></thead><tbody>${rows.map(([k, r]) => `<tr><td>${esc(k)}</td><td class="r num">${r.n}</td><td class="r num">${num(r.g)} g</td><td class="r num">${hm(r.h)}</td><td class="r num"><b>${eur(r.eur)}</b></td></tr>`).join('')}</tbody></table></div></div>`;
  const tot = fs.reduce((a, j) => a + jobCostOf(j), 0);
  const mat = j => { const u = usesOf(j)[0]; const sp = u && S.spools.find(x => x.id === u.spoolId); return sp ? sp.material : ''; };
  return `<section class="panel"><div class="panel-h"><h2>Falhas: onde se perde dinheiro</h2><span class="muted">${fs.length} falha${fs.length === 1 ? '' : 's'} · ${eur(tot)} (filamento, energia e desgaste)</span></div>
    <div class="prof-grid">${tbl('Por causa', g(j => j.reason))}${tbl('Por impressora', g(j => (S.printers.find(p => p.id === j.printerId) || {}).name))}${tbl('Por material', g(mat))}</div></section>`;
}

/* ---------- ecrã "Hoje" ---------- */
const doneKey = () => 'g3d-hoje-' + today();
const doneSet = () => { try{ return new Set(JSON.parse(localStorage.getItem(doneKey()) || '[]')); }catch(e){ return new Set(); } };
function todayTasks(){
  const now = Date.now(), soon = now + 2 * 3600e3, T = [], add = (sec, key, title, sub, btn) => T.push({sec, key, title, sub, btn});
  const pn = id => (S.printers.find(p => p.id === id) || {}).name || '';
  S.plan.filter(p => p.status === 'a_imprimir').forEach(p => { const e = planEnd(p).getTime(); add('impressora', 'run-' + p.id, `${p.desc}`, `${pn(p.printerId)} · ${e <= now ? '<b>já deve ter terminado</b>' : 'termina às ' + fmtDT(localDT(planEnd(p))).slice(-5)}`, `<button class="btn sm ${e <= now ? 'primary' : ''}" data-act="plan-done" data-id="${p.id}">Registar fim</button>`); });
  S.plan.filter(p => p.status === 'planeada' && p.start && new Date(p.start).getTime() <= soon).sort((a, b) => a.start.localeCompare(b.start)).forEach(p => { const dry = filsOf(p).map(f => S.spools.find(x => x.id === (f.spoolId || String(f.mat || '').replace(/^s:/, '')))).filter(sp => sp && needsDry(sp));
    add('lancar', 'go-' + p.id, p.desc, `${pn(p.printerId)} · ${fmtDT(p.start)}${printSummary(S.parts.find(x => x.id === p.partId)).text ? ' · ' + esc(printSummary(S.parts.find(x => x.id === p.partId)).text) : ''}${dry.length ? ` · <b class="neg-txt">secar ${dry.map(sp => esc(sp.serial || sp.color)).join(', ')}</b>` : ''}`, `<button class="btn sm" data-act="plan-start" data-id="${p.id}">Iniciar</button>`); });
  dryDue().forEach(({sp, plans}) => add('lancar', 'dry-' + sp.id, `Secar a bobine ${sp.serial || ''} ${spoolLabel(sp)}`, `${dryText(sp)} · usada em ${plans.length} impressão(ões) nas próximas 48 h`, `<button class="btn sm" data-act="spool-dried" data-id="${sp.id}">Sequei</button>`));
  S.orders.filter(o => !o.closed).forEach(o => { const t = orderState(o);
    t.fin.filter(f => f.printed && !f.complete).forEach(f => add('acabar', 'fin-' + o.id + f.it.id, `${f.it.desc}`, `${o.number} · ${clientName(o) || (o.stock ? 'stock' : '')} · ${f.nDone}/${f.n} passos`, `<button class="btn sm" data-act="edit-order" data-id="${o.id}">Abrir</button>`));
    if (t.status === 'pronta' && o.stock && !o.stockIn) add('entregar', 'sin-' + o.id, `${o.number}: dar entrada no stock`, (o.items || []).map(i => `${i.qty} × ${esc(i.desc)}`).join(', '), `<button class="btn sm" data-act="stock-in" data-id="${o.id}">Dar entrada</button>`);
    else if (t.status === 'pronta' && !o.stock) { const told = (o.notices || []).some(n => n.kind === 'pronta' || n.kind === 'enviada'); add('entregar', 'del-' + o.id, `${o.number} · ${clientName(o) || ''}`, `${told ? 'Cliente avisado · ' : ''}embalar e ${o.ship && o.ship.code ? 'enviar' : 'entregar'}${orderMoney(o).due > .004 ? ` · falta receber ${eur(orderMoney(o).due)}` : ''}`, told ? `<button class="btn sm" data-act="edit-order" data-id="${o.id}">Abrir</button>` : `<button class="btn sm" data-act="notify-order" data-id="${o.id}">Avisar</button>`); }
    if (t.open && o.due && o.due <= addDaysStr(today(), 1) && !o.stock) add('prazos', 'due-' + o.id, `${o.number} · ${clientName(o) || ''}`, `${o.due < today() ? '<b class="neg-txt">atrasada</b>' : o.due === today() ? 'prazo hoje' : 'prazo amanhã'} · ${OSTATUS[t.status][0]} · ${t.done}/${t.total} peças`, `<button class="btn sm" data-act="edit-order" data-id="${o.id}">Abrir</button>`); });
  S.quotes.filter(q => q.status === 'enviado' && quoteRemind(q).due).forEach(q => add('contactos', 'rq-' + q.id, `Orçamento ${q.number} · ${clientName(q) || ''}`, quoteRemind(q).text, `<button class="btn sm" data-act="remind-quote" data-id="${q.id}">Lembrar</button>`));
  S.leads.filter(l => l.kind === 'empresa' && l.nextDate && l.nextDate <= today() && !['ganho', 'perdido'].includes(l.stage)).forEach(l => add('contactos', 'ld-' + l.id, `${l.company || l.name}`, `${STAGES[l.stage || 'a_contactar'][0]}${l.nextAction ? ' · ' + esc(l.nextAction) : ''}`, `<button class="btn sm" data-act="edit-lead" data-id="${l.id}">Abrir</button>`));
  S.claims.filter(c => c.status !== 'resolvida').forEach(c => add('contactos', 'cl-' + c.id, `Reclamação ${c.number}`, `${esc(CKIND[c.kind] || '')} · ${esc(CACT[c.action] || '')}`, `<button class="btn sm" data-act="edit-claim" data-id="${c.id}">Abrir</button>`));
  stockRows().filter(r => r.low).forEach(r => add('stock', 'low-' + r.p.id + r.vid, `Stock baixo: ${r.name}`, `${r.qty} em stock${r.prod ? ` + ${r.prod} em produção` : ''} · mínimo ${r.min}`, `<button class="btn sm" data-act="restock" data-id="${r.p.id}" data-v="${r.vid}" data-n="${r.need}">Repor ${r.need}</button>`));
  const lead = +(settings().campLead ?? 30); upcomingCampaigns(lead).forEach(c => add('stock', 'camp-' + c.id + c.date, `Preparar: ${c.name} (${fmtDate(c.date)})`, (h => h.length ? 'No ano passado: ' + h.map(([k, q]) => `${q} × ${esc(k)}`).join(', ') : 'Fotografias, publicações e stock')(campaignHistory(c)), ''));
  S.todos.filter(t => !t.done || t.doneAt === today()).forEach(t => T.push({sec:'minhas', key:'todo-' + t.id, todo:t, title:esc(t.text), sub:t.date && t.date !== today() ? (t.date < today() ? `<b class="neg-txt">desde ${fmtDate(t.date)}</b>` : fmtDate(t.date)) : '', btn:''}));
  return T;
}
const HSEC = [['impressora', 'Nas impressoras agora'], ['lancar', 'Para lançar nas próximas 2 horas'], ['acabar', 'Acabamento e montagem'], ['entregar', 'Embalar e entregar'], ['prazos', 'Prazos de hoje e amanhã'], ['contactos', 'Contactos e reclamações'], ['stock', 'Stock e campanhas'], ['minhas', 'As minhas tarefas']];
function vToday(){
  const T = todayTasks(), done = doneSet(), left = T.filter(t => !(t.todo ? t.todo.done : done.has(t.key))).length;
  const sec = ([k, l]) => { const ts = T.filter(t => t.sec === k); if (!ts.length && k !== 'minhas') return '';
    return `<section class="panel"><div class="panel-h"><h2>${l}</h2><span class="muted">${ts.length}</span></div>${ts.length ? `<ul class="tasks-l">${ts.map(t => { const ok = t.todo ? t.todo.done : done.has(t.key); return `<li class="${ok ? 'done' : ''}"><button type="button" class="tick" data-act="${t.todo ? 'todo-tick' : 'hoje-tick'}" data-id="${t.todo ? t.todo.id : esc(t.key)}" aria-label="${ok ? 'Desmarcar' : 'Marcar como feito'}" aria-pressed="${ok}"></button><div class="txt">${t.title}${t.sub ? `<small>${t.sub}</small>` : ''}</div>${ok ? '' : t.btn}${t.todo ? `<button type="button" class="btn ghost sm" data-act="todo-del" data-id="${t.todo.id}" aria-label="Apagar">✕</button>` : ''}</li>`; }).join('')}</ul>` : ''}
      ${k === 'minhas' ? `<form class="todo-add" data-act-form="todo"><input id="todo-text" placeholder="Nova tarefa (ex.: comprar caixas de envio)" autocomplete="off"><input id="todo-date" type="date" value="${today()}" aria-label="Data"><button type="button" class="btn sm" data-act="todo-add">Adicionar</button></form>` : ''}</section>`; };
  return `<div class="head"><div><div class="eyebrow">${new Date().toLocaleDateString('pt-PT', {weekday:'long', day:'numeric', month:'long'})}</div><h1>Hoje</h1><p>${left ? `${left} tarefa${left === 1 ? '' : 's'} por fazer` : 'Tudo em dia.'}</p></div><div class="actions"><a class="btn" href="#oficina">Ecrã da oficina</a></div></div>
    ${HSEC.map(sec).join('')}`;
}

/* ---------- ecrã da oficina (quiosque) ---------- */
let kioskT = null, wakeLock = null;
async function kioskWake(on){ try{ if (on && 'wakeLock' in navigator && !wakeLock){ wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } if (!on && wakeLock){ await wakeLock.release(); wakeLock = null; } }catch(e){} }
function vKiosk(){
  clearInterval(kioskT); kioskT = setInterval(() => { if (current() === 'oficina') render(); else { clearInterval(kioskT); kioskWake(false); document.body.classList.remove('kiosk'); } }, 30000);
  document.body.classList.add('kiosk'); kioskWake(true);
  const now = new Date();
  const cards = S.printers.map(pr => {
    const run = S.plan.find(p => p.printerId === pr.id && p.status === 'a_imprimir');
    const next = S.plan.filter(p => p.printerId === pr.id && p.status === 'planeada').sort((a, b) => a.start.localeCompare(b.start)).slice(0, 2);
    let body;
    if (run){ const s0 = new Date(run.start), e = planEnd(run), pct = Math.max(0, Math.min(100, (now - s0) / (e - s0) * 100)), left = (e - now) / 3600e3;
      body = `<div class="k-run"><span class="k-lab">A imprimir</span><b>${esc(run.desc)}</b><div class="k-bar"><i style="width:${pct.toFixed(0)}%"></i></div><span class="${left <= 0 ? 'k-alert' : ''}">${left <= 0 ? 'Já deve ter terminado' : `Termina às ${fmtDT(localDT(e)).slice(-5)} · faltam ${hm(left)}`}</span></div>`; }
    else body = `<div class="k-run idle"><span class="k-lab">${pr.status === 'parada' ? 'Parada' : 'Livre'}</span></div>`;
    const nx = next.map(p => { const late = new Date(p.start) < now; const dry = filsOf(p).map(f => S.spools.find(x => x.id === (f.spoolId || String(f.mat || '').replace(/^s:/, '')))).filter(sp => sp && needsDry(sp)); const ps = printSummary(S.parts.find(x => x.id === p.partId));
      return `<li class="${late ? 'late' : ''}"><b>${fmtDT(p.start).slice(-5)}${p.start.slice(0, 10) !== today() ? ' · ' + fmtDate(p.start.slice(0, 10)).slice(0, 5) : ''}</b> ${esc(p.desc)}${ps.text ? `<small>${esc(ps.text)}</small>` : ''}${dry.length ? `<small class="k-alert">Secar ${dry.map(sp => esc(sp.serial || sp.color)).join(', ')}</small>` : ''}</li>`; }).join('');
    return `<article class="k-card"><h2>${esc(pr.name)}</h2>${body}${nx ? `<div class="k-next"><span class="k-lab">A seguir</span><ul>${nx}</ul></div>` : ''}</article>`;
  }).join('');
  const T = todayTasks(), fin = T.filter(t => t.sec === 'acabar').length, del = T.filter(t => t.sec === 'entregar').length, due = T.filter(t => t.sec === 'prazos').length;
  return `<div class="kiosk-v"><header class="k-h"><div class="k-brand">${serraSvg('#F4B04A', 26)}<b>Serras<i>3D</i></b><span>Oficina</span></div><div class="k-clock">${now.toLocaleTimeString('pt-PT', {hour:'2-digit', minute:'2-digit'})}</div><div class="k-act"><button class="btn sm" data-act="kiosk-full">Ecrã inteiro</button><a class="btn sm" href="#hoje">Sair</a></div></header>
    <div class="k-grid">${cards || '<p>Sem impressoras.</p>'}</div>
    <footer class="k-f"><span><b>${fin}</b> para acabar</span><span><b>${del}</b> para embalar/entregar</span><span class="${due ? 'k-alert' : ''}"><b>${due}</b> com prazo hoje/amanhã</span><span class="muted">Atualiza sozinho a cada 30 s</span></footer></div>`;
}

/* ---------- notificações no telemóvel (Web Push) ---------- */
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64u = s => { const p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...b].map(c => c.charCodeAt(0))); };
async function pushSub(){ const reg = await navigator.serviceWorker.getRegistration(); return reg ? reg.pushManager.getSubscription() : null; }
async function pushEnable(prefs){
  if (!pushSupported()) throw new Error('Este navegador não suporta notificações. No iPhone, instale primeiro a app no ecrã principal (Partilhar → Adicionar ao ecrã principal) e abra-a a partir daí.');
  const key = CFG.vapidPublicKey; if (!key) throw new Error('Falta a chave pública das notificações (config.js).');
  const perm = await Notification.requestPermission(); if (perm !== 'granted') throw new Error('As notificações foram bloqueadas. Autorize-as nas definições do navegador para este site.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription(); if (!sub) sub = await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:b64u(key)});
  const {error} = await sb.rpc('push_subscribe', {p_ws:WS, p_sub:sub.toJSON(), p_prefs:prefs}); if (error) throw error;
}
async function pushDisable(){ const sub = await pushSub(); if (sub){ await sb.rpc('push_unsubscribe', {p_endpoint:sub.endpoint}).catch(() => {}); await sub.unsubscribe().catch(() => {}); } }
async function renderPushBox(){
  const box = $('#push-box'); if (!box) return;
  if (!pushSupported()){ box.innerHTML = '<p class="muted" style="margin:0">Este navegador não suporta notificações. No iPhone/iPad: instale a app no ecrã principal (Partilhar → Adicionar ao ecrã principal) e abra-a a partir do ícone.</p>'; return; }
  let on = false, prefs = {print:true, accept:true, stock:true};
  if (!(await navigator.serviceWorker.getRegistration().catch(() => null))){ box.innerHTML = '<p class="muted" style="margin:0">Abra a aplicação pelo endereço https://gestao.serras3d.pt (ou pela app instalada) para ativar as notificações.</p>'; return; }
  try{ const sub = await pushSub(); if (sub){ const {data} = await sb.rpc('push_status', {p_endpoint:sub.endpoint}); on = !!(data && data.on); if (data && data.prefs) prefs = {...prefs, ...data.prefs}; } }catch(e){}
  box.innerHTML = `<div class="row">${[['print', 'Impressão a terminar'], ['accept', 'Cliente aceitou um orçamento'], ['stock', 'Stock de artigos abaixo do mínimo']].map(([k, l]) => `<label class="check"><input type="checkbox" id="pu-${k}" ${prefs[k] !== false ? 'checked' : ''}> ${l}</label>`).join('')}</div>
    <div class="actions" style="justify-content:flex-start">${on ? '<span class="pill ok">Ativas neste aparelho</span><button type="button" class="btn sm" data-act="push-on">Guardar escolhas</button><button type="button" class="btn sm" data-act="push-test">Enviar teste</button><button type="button" class="btn ghost sm" data-act="push-off">Desativar</button>' : '<button type="button" class="btn primary sm" data-act="push-on">Ativar neste aparelho</button>'}</div>`;
}

/* ---------- arrastar impressões planeadas no gráfico ---------- */
(() => {
  let d = null, justDragged = 0;
  document.addEventListener('pointerdown', e => {
    const bar = e.target.closest('.g-bar.planeada'); if (!bar || e.button > 0) return;
    const inner = bar.closest('.g-inner'), track = bar.closest('.g-track');
    d = {bar, inner, track, id:bar.dataset.id, x0:e.clientX, y0:e.clientY, left0:bar.offsetLeft, moved:false, pid:track.dataset.pid};
    bar.setPointerCapture(e.pointerId);
  });
  document.addEventListener('pointermove', e => {
    if (!d) return;
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    if (!d.moved){ d.moved = true; d.bar.classList.add('dragging'); d.tip = document.createElement('i'); d.tip.className = 'g-tip'; d.bar.appendChild(d.tip); }
    const el = document.elementsFromPoint(e.clientX, e.clientY).find(x => x.classList && x.classList.contains('g-track') && x.dataset.pid);
    if (el && el !== d.track){ el.appendChild(d.bar); d.track = el; }
    const w = d.track.clientWidth, span = +d.inner.dataset.span, start = +d.inner.dataset.start;
    let px = Math.max(0, Math.min(w - 4, d.left0 + dx));
    let t = start + px / w * span; t = Math.round(t / 900e3) * 900e3; px = (t - start) / span * w;
    d.bar.style.left = px / w * 100 + '%'; d.t = t; d.pid = d.track.dataset.pid;
    d.tip.textContent = `${fmtDT(localDT(new Date(t)))} · ${(S.printers.find(p => p.id === d.pid) || {}).name || ''}`;
  });
  const end = async e => {
    if (!d) return; const x = d; d = null;
    if (!x.moved) return;
    justDragged = Date.now(); x.bar.classList.remove('dragging');
    const p = S.plan.find(q => q.id === x.id); if (!p || x.t == null){ render(); return; }
    const when = new Date(x.t), ns = nextStart(when);
    await put('plan', {...p, start:localDT(when), printerId:x.pid});
    const others = S.plan.filter(q => q.id !== p.id && q.printerId === x.pid && activePlan(q) && new Date(q.start) < planEnd({...p, start:localDT(when)}) && planEnd(q) > when);
    toast(`${p.desc}: ${fmtDT(localDT(when))}${ns - when > 60e3 ? ' · atenção: fora do horário da oficina' : ''}${others.length ? ' · sobrepõe-se a outra impressão' : ''}.`);
    render();
  };
  document.addEventListener('pointerup', end); document.addEventListener('pointercancel', e => { if (d){ d = null; render(); } });
  document.addEventListener('click', e => { if (Date.now() - justDragged < 400 && e.target.closest('.g-bar')){ e.stopPropagation(); e.preventDefault(); } }, true);
})();

/* ---------- eventos ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, id = b.dataset.id;
  const find = (c) => S[c].find(x => x.id === id);
  try{
    switch (a){
      case 'close': closeDlg(); break;
      case 'filter': st[b.dataset.k] = b.dataset.k === 'gDays' ? +b.dataset.v : b.dataset.v; render(); break;
      case 'new-spool': spoolForm(); break;
      case 'edit-spool': spoolForm(find('spools')); break;
      case 'weigh': weighForm(find('spools')); break;
      case 'labels': labelsDlg(b.dataset.id); break;
      case 'scan-spool': { const t = await scanCode('Ler o código da bobine'); if (!t) break; const sp = spoolFromCode(t); sp ? spoolDlg(sp) : toast(`Não há nenhuma bobine com o código ${t}.`); break; }
      case 'scan-sel': { const t = await scanCode('Escolher a bobine pelo código'); if (!t) break; const sp = spoolFromCode(t), el = document.getElementById(b.dataset.sel);
        if (!sp){ toast(`Não há nenhuma bobine com o código ${t}.`); break; }
        if (!el) break;
        if (![...el.options].some(o => o.value === sp.id)){ const o = document.createElement('option'); o.value = sp.id; o.textContent = `${sp.serial} · ${spoolLabel(sp)} — ${num(spoolRemain(sp))} g`; el.append(o); }
        el.value = sp.id; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true}));
        toast(`Bobine ${sp.serial} · ${spoolLabel(sp)} (${num(spoolRemain(sp))} g)`); break; }
      case 'olabels': orderLabelsDlg(b.dataset.id); break;
      case 'step-tog': await toggleStep(b.dataset.o, b.dataset.item, b.dataset.step, b.checked); break;
      case 'add-step': { const w = document.createElement('div'); w.innerHTML = stepsEditor.row(b.dataset.px, {name:b.dataset.name || '', min:10}); const r = w.firstElementChild; $('#' + b.dataset.px + '-steps').append(r); if (!b.dataset.name) r.querySelector('input').focus(); onInput && onInput(); break; }
      case 'remind-quote': { const q = find('quotes'); if (q) remindQuoteDlg(q); break; }
      case 'rm-send': { const q = remindQuoteDlg.q, msg = val('rm-msg'), via = b.dataset.via, to = b.dataset.to || '';
        if (via === 'whatsapp') window.open(`https://wa.me/${to}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
        else if (via === 'email') location.href = `mailto:${to}?subject=${encodeURIComponent('Orçamento ' + q.number)}&body=${encodeURIComponent(msg)}`;
        else { try{ await navigator.clipboard.writeText(msg); }catch(e){} }
        await markReminded(q, via); closeDlg(); toast(via === 'copia' ? 'Mensagem copiada. Lembrete registado.' : 'Lembrete registado.'); render(); break; }
      case 'rm-snooze': { const q = find('quotes'); await put('quotes', {...q, snoozeUntil:addDaysStr(today(), 3)}); closeDlg(); toast('Aviso adiado 3 dias.'); render(); break; }
      case 'rm-lost': { const q = find('quotes'); await put('quotes', {...q, status:'recusado'}); closeDlg(); toast(`Orçamento ${q.number} marcado como recusado.`); render(); break; }
      case 'th-setup': thermalDlg(); break;
      case 'th-test': { const c = thermalDlg.read(); saveThermal(c); b.disabled = true; try{ await thermalTest(); toast('Teste enviado para a impressora.'); }catch(e){ toast(e.message || String(e)); } finally{ b.disabled = false; } break; }
      case 'ol-thermal': { const os = [...document.querySelectorAll('[data-ol]:checked')].map(i => S.orders.find(o => o.id === i.dataset.ol)).filter(Boolean);
        if (!os.length){ toast('Escolha pelo menos uma encomenda.'); break; }
        b.disabled = true; b.textContent = 'A imprimir…';
        try{ const n = await thermalPrintLabels(os, val('ol-mode'), Math.min(20, Math.max(1, Math.round(numv('ol-vol')))), false); toast(`${n} etiqueta${n === 1 ? '' : 's'} enviada${n === 1 ? '' : 's'} para a impressora.`); }
        catch(e){ console.error(e); toast((e.message || String(e)) + ' Pode configurar a impressora ou usar o PDF.'); }
        finally{ b.disabled = false; b.textContent = 'Imprimir na térmica'; } break; }
      case 'new-fair': fairForm(); break;
      case 'pos-order': posOrderDlg(); break;
      case 'pos-extra': { const x = posExtras().find(y => y.id === b.dataset.id); if (x) cartAddExtra(x); break; }
      case 'new-lead': leadForm(null, {kind:b.dataset.v || 'pessoa', source:b.dataset.v === 'empresa' ? 'Empresa' : 'Feira'}); break;
      case 'edit-lead': leadForm(find('leads')); break;
      case 'lead-client': { const l = find('leads'); if (!l) break; const c = await leadToClient(l); closeDlg(); toast(`${c.name} passou a cliente.`); render(); break; }
      case 'lead-quote': { let l = find('leads'); if (!l) break; let cid = l.clientId; if (!cid || !S.clients.some(c => c.id === cid)) cid = (await leadToClient(l)).id; l = S.leads.find(x => x.id === l.id); if (l && l.stage === 'a_contactar') await put('leads', {...l, stage:'proposta'}); closeDlg(); quoteForm(null, {clientId:cid, corp:true, corpText:l ? l.interest || '' : ''}); break; }
      case 'lead-optout': { const l = find('leads'); if (!l) break; await put('leads', {...l, optOut:!l.optOut, optOutAt:l.optOut ? '' : today()}); closeDlg(); toast(l.optOut ? 'Volta a receber mensagens.' : 'Registado: não volta a receber mensagens.'); render(); break; }
      case 'broadcast': broadcastDlg(S.leads.filter(l => (l.kind || 'pessoa') === 'pessoa' && (!st.leadFair || l.fairId === st.leadFair))); break;
      case 'bc-email': { const ls = broadcastDlg.list.filter(l => l.email); location.href = `mailto:?bcc=${encodeURIComponent(ls.map(l => l.email).join(','))}&subject=${encodeURIComponent('Novidades Serras3D')}&body=${encodeURIComponent(val('bc-msg'))}`; for (const l of ls) await put('leads', {...l, lastMsgAt:new Date().toISOString()}); break; }
      case 'bc-copy': { try{ await navigator.clipboard.writeText(val('bc-msg')); toast('Mensagem copiada.'); }catch(e){} break; }
      case 'bc-wa': { const l = S.leads.find(x => x.id === b.dataset.id); if (!l) break; const ph = String(l.phone).replace(/\D/g, ''); window.open(`https://wa.me/${ph.length === 9 ? '351' + ph : ph}?text=${encodeURIComponent(val('bc-msg'))}`, '_blank', 'noopener'); await put('leads', {...l, lastMsgAt:new Date().toISOString()}); b.textContent = 'Enviado ✓'; b.disabled = true; break; }
      case 'consign-deliver': { const c = S.clients.find(x => x.id === b.dataset.id); if (c) consignDeliverDlg(c); break; }
      case 'consign-settle': { const c = S.clients.find(x => x.id === b.dataset.id); if (c) consignSettleDlg(c); break; }
      case 'new-claim': claimForm(null, ''); break;
      case 'edit-claim': claimForm(find('claims')); break;
      case 'order-claim': { const o = await orderForm.save(); claimForm(null, o.id); break; }
      case 'claim-repair': await claimRepair(); break;
      case 'spool-dried': { const sp = find('spools'); if (!sp) break; await put('spools', {...sp, driedAt:today()}); if ($('#dlg').open && $('#dlg').querySelector('[data-act="spool-dried"]')) closeDlg(); toast(`Bobine ${sp.serial || ''} marcada como seca hoje.`); render(); break; }
      case 'hoje-tick': { const d = doneSet(), k = b.dataset.id; d.has(k) ? d.delete(k) : d.add(k); try{ localStorage.setItem(doneKey(), JSON.stringify([...d])); }catch(e){} render(); break; }
      case 'todo-tick': { const t = find('todos'); if (t) await put('todos', {...t, done:!t.done, doneAt:t.done ? '' : today()}); render(); break; }
      case 'todo-del': await del('todos', id); break;
      case 'todo-add': { const t = val('todo-text').trim(); if (!t) break; await put('todos', {id:uid(), text:t, date:val('todo-date') || today(), done:false, createdAt:new Date().toISOString()}); render(); setTimeout(() => $('#todo-text') && $('#todo-text').focus(), 50); break; }
      case 'kiosk-full': { try{ document.fullscreenElement ? await document.exitFullscreen() : await document.documentElement.requestFullscreen(); }catch(e){ toast('Este aparelho não permite ecrã inteiro.'); } break; }
      case 'push-on': { b.disabled = true; try{ await pushEnable({print:$('#pu-print').checked, accept:$('#pu-accept').checked, stock:$('#pu-stock').checked}); toast('Notificações ativas neste aparelho.'); }catch(e){ toast(e.message || String(e)); } renderPushBox(); break; }
      case 'push-off': { await pushDisable(); toast('Notificações desativadas neste aparelho.'); renderPushBox(); break; }
      case 'push-test': { b.disabled = true; try{ const {data, error} = await sb.functions.invoke('push-notify', {body:{test:true, workspace:WS}}); if (error || (data && data.error)) throw new Error((data && data.error) || error.message); toast('Notificação de teste enviada.'); }catch(e){ toast('Não foi possível enviar: ' + (e.message || e)); } b.disabled = false; break; }
      case 'use-ship': $('#q-ship').value = b.dataset.v; onInput && onInput(); break;
      case 'add-px': { const w = document.createElement('div'); w.innerHTML = posExtrasEditor.row(); $('#px-list').append(w.firstElementChild); break; }
      case 'add-sr': { const w = document.createElement('div'); w.innerHTML = shipRatesEditor.row(); $('#sr-list').append(w.firstElementChild); break; }
      case 'edit-fair': fairForm(find('fairs')); break;
      case 'cash-open': cashOpenDlg(); break;
      case 'cash-close': cashCloseDlg(); break;
      case 'add-fc': { const w = document.createElement('div'); w.innerHTML = fixedCostsEditor.row(); $('#fc-list').append(w.firstElementChild); break; }
      case 'fix-price': { const x = artMargin(S.parts.find(p => p.id === b.dataset.id)); if (!x) break; await put('parts', {...x.p, fixedPrice:x.sugg, costRef:r2(x.cost)}); toast(`${x.p.name}: preço atualizado para ${eur(x.sugg)}.`); render(); break; }
      case 'price-labels': priceLabelsDlg(b.dataset.id); break;
      case 'pl-thermal': { const items = await priceLabelItems(); if (!items) break; b.disabled = true;
        try{ await ensureBarcode(); const cfg = thermalCfg(); const doc = priceLabelsDoc(rasterDocClass(cfg), items, 'termica'); await thermalSend(escposFromCanvases(doc.pages, cfg), cfg, false); toast(`${items.length} etiqueta${items.length === 1 ? '' : 's'} enviada${items.length === 1 ? '' : 's'} para a impressora.`); }
        catch(e){ console.error(e); toast((e.message || String(e)) + ' Pode configurar a impressora nas etiquetas das encomendas ou usar o PDF.'); } finally{ b.disabled = false; } break; }
      case 'pos-scan': { const t = await scanCode('Ler o código do artigo'); if (t) posCode(t); break; }
      case 'stock-order': stockOrderDlg(b.dataset.id, b.dataset.v); break;
      case 'restock': stockOrderDlg(b.dataset.id, b.dataset.v, +b.dataset.n || 1); break;
      case 'stock-adj': stockAdjustDlg(b.dataset.id, b.dataset.v || ''); break;
      case 'stock-in': { const o = S.orders.find(x => x.id === b.dataset.id); if (!o) break; b.disabled = true; const n = await stockIn(o); closeDlg(); toast(`${n.number}: deu entrada no stock.`); render(); break; }
      case 'use-stock': case 'unuse-stock': { const cur = orderForm.current && orderForm.current(); if (!cur) break; await orderForm.save(); const n = await useStock(cur, b.dataset.line, b.dataset.act === 'unuse-stock'); toast(b.dataset.act === 'unuse-stock' ? 'Artigos devolvidos ao stock.' : 'Artigos tirados do stock: já não entram na produção.'); orderForm(n); break; }
      case 'order-link': { const cur = await orderForm.save(); const n = cur.share ? cur : await orderLink(cur); orderShareDlg(n); break; }
      case 'notify-order': { const o = S.orders.find(x => x.id === b.dataset.id); if (o) noticeDlg(o); break; }
      case 'order-notify': { const cur = await orderForm.save(); noticeDlg(cur); break; }
      case 'osh-copy': { const u = $('#osh-url'); u.select(); try{ await navigator.clipboard.writeText(u.value); toast('Link copiado.'); }catch(e){ document.execCommand('copy'); } break; }
      case 'osh-off': { const o = S.orders.find(x => x.id === b.dataset.id); if (o){ const n = cp(o); delete n.share; await put('orders', n); closeDlg(); toast('Link desativado.'); } break; }
      case 'nt-send': { const o = noticeDlg.o, msg = val('nt-msg'), via = b.dataset.via, to = b.dataset.to || '', kind = val('nt-kind');
        if (via === 'whatsapp') window.open(`https://wa.me/${to}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
        else if (via === 'email') location.href = `mailto:${to}?subject=${encodeURIComponent('Encomenda ' + o.number)}&body=${encodeURIComponent(msg)}`;
        else { try{ await navigator.clipboard.writeText(msg); }catch(e){} }
        const fresh = cp(S.orders.find(x => x.id === o.id) || o); fresh.notices = [...(fresh.notices || []), {kind, via, at:new Date().toISOString()}]; await put('orders', fresh);
        closeDlg(); toast(via === 'copia' ? 'Mensagem copiada. Aviso registado.' : 'Aviso registado.'); render(); break; }
      case 'pos-add': { const p = S.parts.find(x => x.id === b.dataset.id); if (p) posPick(p); break; }
      case 'pos-addv': { const p = S.parts.find(x => x.id === b.dataset.id), v = variantsOf(p).find(x => x.id === b.dataset.v); closeDlg(); cartAdd(p, v); break; }
      case 'cart-inc': case 'cart-dec': { const l = CART.find(x => x.k === b.dataset.k); if (l){ l.qty += b.dataset.act === 'cart-inc' ? 1 : -1; if (l.qty <= 0) CART.splice(CART.indexOf(l), 1); } renderCart(); break; }
      case 'cart-clear': CART = []; renderCart(); break;
      case 'cart-disc': { const t = cartTotals(0); openDlg('Desconto na venda', `${F('cd-v', 'Desconto (€)', inp('cd-v', CART.disc || '', 'number', 'min="0" step="0.5" inputmode="decimal"'))}<div class="cash-quick">${[5, 10, 15, 20].map(p => `<button type="button" class="btn sm" data-act="cd-pct" data-v="${r2(t.gross * p / 100)}">${p}% (${eur(t.gross * p / 100)})</button>`).join('')}</div>`, {submit:'Aplicar', handler: () => { CART.disc = Math.max(0, numv('cd-v')); closeDlg(); renderCart(); }}); break; }
      case 'cd-pct': $('#cd-v').value = b.dataset.v; break;
      case 'cart-pay': salePayDlg(); break;
      case 'sp-cash': $('#sp-cash').value = b.dataset.v; onInput && onInput(); break;
      case 'sale-cancel': { const x = S.sales.find(y => y.id === b.dataset.id); if (!x) break; confirmDlg(`Anular a venda ${x.number}?`, `Valor: ${eur(x.total)}. Os artigos voltam ao stock.`, 'Anular venda', () => saleCancel(x.id)); break; }
      case 'use-eta': { $('#q-delivery').value = b.dataset.v; onInput && onInput(); break; }
      case 'pt-sugg': { $('#pt-sell').value = r2(partCalc({...partForm.read(), price:null}).price).toFixed(2); onInput && onInput(); break; }
      case 'file-get': fileGet(FILESV[b.dataset.px][+b.dataset.i]); break;
      case 'file-rm': { const px = b.dataset.px, f = FILESV[px].splice(+b.dataset.i, 1)[0]; if (f && FILESNEW.includes(f.path)){ FILESNEW.splice(FILESNEW.indexOf(f.path), 1); sb.storage.from(BUCKET).remove([f.path]).catch(() => {}); } $(`#${px}-files`).innerHTML = filesList(px); break; }
      case 'img-rm': IMGV[b.dataset.px] = ''; imgRefresh(b.dataset.px); break;
      case 'add-comp': { const w = document.createElement('div'); w.innerHTML = artigoForm.compRow(); $('#ar-comps').append(w.firstElementChild); onInput && onInput(); break; }
      case 'add-var': { const w = document.createElement('div'); w.innerHTML = artigoForm.varRow(); $('#ar-vars').append(w.firstElementChild); w.firstElementChild; $('#ar-vars .var-row:last-child input').focus(); break; }
      case 'add-cost': { const w = document.createElement('div'); w.innerHTML = artigoForm.costRow(); $('#ar-costs').append(w.firstElementChild); onInput && onInput(); break; }
      case 'new-art': artigoForm(); break;
      case 'new-printer': printerForm(); break;
      case 'edit-printer': printerForm(find('printers')); break;
      case 'new-maint': maintForm(id); break;
      case 'new-job': jobForm(); break;
      case 'edit-job': jobForm(find('jobs')); break;
      case 'new-quote': quoteForm(); break;
      case 'edit-quote': quoteForm(find('quotes')); break;
      case 'sample': await loadSample(); break;
      case 'add-task': { const r = document.createElement('div'); r.innerHTML = printerForm.taskRow({id:uid(), name:'', interval:100, unit:'h', last:numv('p-hours'), lastDate:today()}); $('#task-rows').append(r.firstElementChild); break; }
      case 'add-part': { const pid = val('q-addpart'); if (!pid){ toast('Escolha um artigo do catálogo.'); break; } quoteForm.addPart(pid, Math.max(1, Math.round(numv('q-addqty')))); $('#q-addpart').value = ''; $('#q-addqty').value = 1; break; }
      case 'refresh-item': quoteForm.refreshItem(b.closest('.qitem').dataset.id); break;
      case 'convert': await convertQuote(find('quotes')); break;
      case 'quote-link': {
        if (val('q-client') === '__new'){ toast('Guarde primeiro o orçamento para criar o cliente.'); break; }
        if (!val('q-number').trim()){ toast('Indique o número do orçamento.'); break; }
        await quoteLink(quoteForm.read()); break;
      }
      case 'sh-copy': { const u = $('#sh-url'); try{ await navigator.clipboard.writeText(u.value); toast('Link copiado.'); }catch(e){ u.select(); toast('Selecione e copie o link.'); } break; }
      case 'sh-off': { const q0 = cp(find('quotes')); delete q0.share; await put('quotes', q0); closeDlg(); toast('O link deixou de funcionar.'); break; }
      case 'convert-current': {
        if (val('q-client') === '__new'){ toast('Guarde primeiro o orçamento para criar o cliente.'); break; }
        const n = quoteForm.read(); if (!n.items.length){ toast('O orçamento não tem peças.'); break; }
        n.status = 'aceite'; await put('quotes', n); await convertQuote(n); break;
      }
      case 'edit-order': orderForm(find('orders')); break;
      case 'plan-order': { let o = find('orders'); if ($('#o-due') && orderForm.save) o = await orderForm.save(); planOrderDlg(o); break; }
      case 'new-plan': planForm(); break;
      case 'edit-plan': planForm(find('plan')); break;
      case 'plan-start': await startPlan(find('plan')); break;
      case 'plan-done': finishPlan(find('plan')); break;
      case 'compact': await compactQueue(id); break;
      case 'logout': await signOut(); break;
      case 'backup-export': await exportBackup(); break;
      case 'lib-add': { const w = document.createElement('div'); w.innerHTML = libRow({type:'PLA', eurKg:20}); const r = w.firstElementChild; $('#lib-rows').append(r); r.querySelector('input').focus(); break; }
      case 'lib-rm': { const r = b.closest('.lib-row'), id = r.dataset.r, used = S.parts.filter(p => filsOf(p).some(f => f.mat === 'm:' + id));
        if (used.length){ toast(`Este material é usado em ${used.length} peça${used.length === 1 ? '' : 's'} (${used.slice(0, 3).map(p => p.name).join(', ')}${used.length > 3 ? '…' : ''}). Mude-as primeiro.`); break; }
        if (document.querySelectorAll('#lib-rows .lib-row').length <= 1){ toast('A biblioteca precisa de pelo menos um material.'); break; }
        r.remove(); toast('Material removido. Carregue em Guardar definições.'); break; }
      case 'bm-save': if (await bmSave()) toast('Cópia por email guardada.'); break;
      case 'bm-test': await bmTest(); break;
      case 'team-invite': case 'team-uninvite': case 'team-rm': await teamAction(a, id); break;
      case 'new-purchase': purchaseForm(); break;
      case 'edit-purchase': purchaseForm(find('purchases')); break;
      case 'add-pline': { const k = b.dataset.kind, s0 = settings(); const l = k === 'bobine' ? {id:uid(), kind:k, material:Object.keys(s0.matPrices)[0] || 'PLA', brand:'', color:'', hex:'#2B2B2B', weight:1000, diameter:'1.75', qty:1, price:20} : k === 'material' ? {id:uid(), kind:k, stockId:'', name:'', category:'Consumíveis', unit:'un.', qty:1, price:0} : {id:uid(), kind:k, desc:'', category:'Outros', qty:1, price:0};
        const w = document.createElement('div'); w.innerHTML = purchaseForm.lineRow(l); $('#p-lines').append(w.firstElementChild); onInput && onInput(); const f = $('#p-lines').lastElementChild.querySelector('input:not([type=color]),select'); if (f) f.focus(); break; }
      case 'rm-pline': b.closest('.pline').remove(); onInput && onInput(); break;
      case 'purchase-receive': {
        const n = validPurchase(purchaseForm.read()); if (!n) break;
        await put('purchases', n); const r = await receivePurchase(n); closeDlg();
        const nb = r.lines.filter(l => l.kind === 'bobine').reduce((a, l) => a + Math.round(+l.qty), 0), nm = r.lines.filter(l => l.kind === 'material').length;
        toast(`Compra recebida${nb ? ` · ${nb} ${nb === 1 ? 'bobine criada' : 'bobines criadas'}` : ''}${nm ? ` · ${nm} ${nm === 1 ? 'material' : 'materiais'} no stock` : ''}.`); break;
      }
      case 'purchase-unreceive': { const p0 = S.purchases.find(x => x.id === purchaseForm.read().id); if (!p0) break; const r = await unreceivePurchase(p0); if (r){ toast('Receção anulada: as bobines e o stock desta compra foram retirados.'); purchaseForm(r); } break; }
      case 'csv-compras': {
        const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`, n2 = v => String(r2(v)).replace('.', ',');
        const rows = ['Compra;Data;Fornecedor;Fatura;Estado;Tipo;Artigo;Categoria;Quantidade;Unidade;Preço unitário;Custo real unitário;Total da linha'];
        [...S.purchases].sort((a, b) => (a.date || '').localeCompare(b.date || '')).forEach(p => { const t = purchaseTotals(p);
          (p.lines || []).forEach(l => rows.push([p.number, p.date, p.supplier, p.invoice, PSTAT[p.status || 'encomendada'][0], LKIND[l.kind], l.kind === 'bobine' ? `${l.material} ${l.color} ${l.brand || ''} ${l.weight} g`.trim() : (l.name || l.desc), lineCat(l), n2(l.qty), l.kind === 'material' ? l.unit : (l.kind === 'bobine' ? 'bobine' : 'un.'), n2(l.price), n2(t.unitCost(l)), n2(lineSub(l))].map(q).join(';')));
          if (+p.shipping) rows.push([p.number, p.date, p.supplier, p.invoice, PSTAT[p.status || 'encomendada'][0], 'Portes', 'Portes de envio', 'Portes', '1', '', n2(p.shipping), '', n2(p.shipping)].map(q).join(';')); });
        await downloads.save({filename:`compras-${today()}.csv`, data:'\ufeff' + rows.join('\r\n')}); break;
      }
      case 'new-stock': stockForm(); break;
      case 'edit-stock': stockForm(find('stock')); break;
      case 'use-stock': useStockForm(find('stock')); break;
      case 'new-client': clientForm(); break;
      case 'edit-client': clientCard(find('clients')); break;
      case 'edit-client-form': clientForm(find('clients'), () => {}); break;
      case 'quote-client': quoteForm(null, {clientId:id}); break;
      case 'new-part': partForm(); break;
      case 'edit-part': { const p = find('parts'); isArt(p) ? artigoForm(p) : partForm(p); break; }
      case 'import-parts': importPartsDlg(); break;
      case 'quote-part': { const p = find('parts'); if (!isArt(p)){ toast('No orçamento só entram artigos. Crie um artigo com esta peça.'); break; } quoteForm(null, {clientId:p.clientId || '', partIds:[p.id]}); break; }
      case 'art-from-part': { const pp = find('parts'); const same = S.parts.filter(a => isArt(a) && (a.comps || []).length === 1 && a.comps[0].partId === pp.id);
        if (same.length) toast(`Já existe o artigo "${same[0].name}" só com esta peça.`);
        artigoForm({id:uid(), kind:'artigo', name:pp.name, ref:pp.ref || '', clientId:pp.clientId || '', comps:[{id:uid(), partId:pp.id, qty:1}], mats:[], steps:[], costs:[], vatRate:pp.vatRate ?? null, fixedPrice:pp.price ?? null, notes:'', img:pp.img || '', thumb:''}, {asNew:true}); break; }
      case 'rm-row': b.closest('.qitem, .item, .task-row').remove(); onInput && onInput(); break;
      case 'rm-srow': b.closest('.srow').remove(); onInput && onInput(); break;
      case 'add-srow': { const w = document.createElement('div'); w.innerHTML = stockEditor.row(b.dataset.px); $('#' + b.dataset.px + '-stock').append(w.firstElementChild); onInput && onInput(); break; }
      case 'fil-add': filAdd(b.dataset.pre); break;
      case 'pay-add': case 'pay-quick': {
        const amt = a === 'pay-quick' ? +b.dataset.v : numv('pa-amount');
        if (!(amt > 0)){ toast('Indique o valor recebido.'); break; }
        const o0 = await orderForm.save(), m = orderMoney(o0);
        const kind = a === 'pay-quick' ? b.dataset.kind : (m.adjDue > 0 ? 'adjudicacao' : 'entrega');
        const o1 = await addPayment(o0, {amount:amt, kind, date:a === 'pay-quick' ? today() : val('pa-date'), method:a === 'pay-quick' ? 'Transferência' : val('pa-method'), note:a === 'pay-quick' ? '' : val('pa-note').trim()});
        toast(`Pagamento de ${eur(amt)} registado.`); orderForm(o1); break;
      }
      case 'pay-rm': { const o0 = await orderForm.save(); o0.payments = (o0.payments || []).filter(p => p.id !== id); await put('orders', o0); toast('Pagamento apagado.'); orderForm(o0); break; }
      case 'pay-preset': { const el = document.getElementById('q-adj'); if (el){ el.value = b.dataset.v; onInput && onInput(); } break; }
      case 'fil-rm': filRm(b); break;
      case 'quote-pdf': {
        const n = quoteForm.read();
        if (val('q-client') === '__new') n._newClient = {name:val('qc-name').trim(), nif:val('qc-nif').trim(), email:val('qc-email').trim(), phone:val('qc-phone').trim()};
        await exportQuotePdf(n); break;
      }
      case 'quote-pdf-id': await exportQuotePdf(find('quotes')); break;
      case 'order-pdf': { const o0 = await orderForm.save(); await exportOrderPdf(o0, b.dataset.kind); break; }
      case 'logo-rm': { st.logo = ''; const keep = {}; document.querySelectorAll('#settings-form input, #settings-form textarea').forEach(i => { if (i.id && i.type !== 'file') keep[i.id] = i.type === 'checkbox' ? i.checked : i.value; }); render(); Object.entries(keep).forEach(([k, v]) => { const el = document.getElementById(k); if (el){ if (typeof v === 'boolean') el.checked = v; else el.value = v; } }); break; }
      case 'copy-quote': {
        const txt = quoteText(quoteForm.read());
        try{ await navigator.clipboard.writeText(txt); toast('Resumo copiado. Cole-o num email ou mensagem.'); }
        catch(err){ openDlg('Resumo do orçamento', `<textarea id="q-copy" style="width:100%;min-height:240px" class="mono">${esc(txt)}</textarea>`, {submit:''}); const t = $('#q-copy'); t.focus(); t.select(); }
        break;
      }
      case 'csv': {
        const jobs = jobsIn(st.month, st.repPrinter);
        const pn = i => (S.printers.find(p => p.id === i) || {}).name || '', sn = i => { const s = S.spools.find(x => x.id === i); return s ? spoolLabel(s) : ''; };
        const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const csv = ['Data;Peça;Cliente;Impressora;Filamento;Gramas;Horas;Resultado;Motivo;Notas'].concat(jobs.map(j => [j.date, j.name, clientName(j), pn(j.printerId), usesOf(j).map(u => `${sn(u.spoolId) || 'Sem bobine'} (${String(r2(u.grams)).replace('.', ',')} g)`).join(' + '), String(r2(sumG(usesOf(j)))).replace('.', ','), String(j.hours).replace('.', ','), j.result, j.reason, j.notes].map(q).join(';'))).join('\r\n');
        try{ await downloads.save({filename:`impressoes-${st.month}.csv`, data:'﻿' + csv}); }catch(err){ if (err && err.code !== 'declined') toast('Não foi possível exportar o ficheiro.'); }
        break;
      }
      case 'del': {
        const col = b.dataset.col, item = find(col);
        if (col === 'parts' && item){ const used = S.parts.filter(a => isArt(a) && (a.comps || []).some(c => c.partId === id)); if (used.length){ toast(`Esta peça faz parte de: ${used.map(a => a.name).join(', ')}. Retire-a primeiro desses artigos.`); break; } }
        if (col === 'purchases' && item && item.applied){ toast('Esta compra já foi recebida. Anule primeiro a receção para retirar as bobines e o stock.'); break; }
        const labels = {spools:'esta bobine', printers:'esta impressora', maint:'este registo de manutenção', jobs:'esta impressão', quotes:'este orçamento', clients:'este cliente', parts:'esta peça do catálogo', orders:'esta encomenda', plan:'esta impressão planeada', purchases:'esta compra', stock:'este material do stock'};
        const extra = col === 'jobs' ? ' O filamento volta a ser somado à bobine e as horas são retiradas da impressora.' : col === 'clients' ? ' Os orçamentos e peças deste cliente mantêm-se, mas deixam de estar ligados à ficha.' : col === 'parts' ? ' Os orçamentos que já a incluem não mudam.' : col === 'orders' ? ' As impressões ainda por fazer são retiradas do planeamento; as já registadas mantêm-se.' : '';
        confirmDlg('Eliminar', `Quer eliminar ${labels[col]}?${extra} Esta ação não pode ser desfeita.`, 'Eliminar', async () => {
          if (col === 'jobs' && item){ await applyJob(item, null); const pl = item.planId && S.plan.find(x => x.id === item.planId); if (pl){ const c = cp(pl); c.status = 'planeada'; delete c.jobId; await put('plan', c); } }
          if (col === 'orders') for (const x of S.plan.filter(x => x.orderId === id && activePlan(x))) await del('plan', x.id);
          if ((col === 'orders' || col === 'maint') && item && (item.stockUses || []).length) await applyStock(item.stockUses, null);
          if (col === 'parts' && item && (item.files || []).length) await sb.storage.from(BUCKET).remove(item.files.map(f => f.path)).catch(() => {});
          await del(col, id); toast('Eliminado.');
        });
        break;
      }
    }
  }catch(err){ /* mensagem já mostrada */ }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('tr.click')) e.target.click(); });
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'dlg-form' && onSubmit){ try{ await onSubmit(); }catch(err){} }
  if (e.target.id === 'settings-form'){
    const s = settings(), lib = readLib();
    if (!lib.length){ toast('A biblioteca precisa de pelo menos um material.'); return; }
    if (lib.some(m => !m.name)){ toast('Dê um nome a cada material da biblioteca.'); return; }
    if (new Set(lib.map(m => m.name.toUpperCase())).size < lib.length){ toast('Há dois materiais com o mesmo nome na biblioteca.'); return; }
    const mp = {...s.matPrices}; lib.forEach(m => { if (m.id === m.type) mp[m.type] = m.eurKg; });
    try{ await putSettings({...s, company:val('s-company').trim() || 'Serras3D', docStyle:val('s-docstyle') || 'serras3d', remindDays:Math.max(1, Math.round(numv('s-remind') || 5)), minMargin:Math.max(0, Math.min(90, numv('s-minmargin'))), fixedCosts:readFixedCosts(), posExtras:readPosExtras(), shipRates:readShipRates(), packG:numv('s-packg'),
      dryMats:val('s-drymats').split(',').map(x => x.trim()).filter(Boolean), dryDays:Math.max(1, Math.round(numv('s-drydays') || 10)), campLead:Math.max(1, Math.round(numv('s-camplead') || 30)),
      campOff:[...document.querySelectorAll('[data-camp]')].filter(i => !i.checked).map(i => i.dataset.camp),
      campaigns:val('s-camps').split('\n').map(l => /^\s*(\d{1,2})\/(\d{1,2})\s+(.+)$/.exec(l)).filter(Boolean).map(m => ({md:`${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, name:m[3].trim()})), kwh:numv('s-kwh'), labor:numv('s-labor'), margin:numv('s-margin'), failure:numv('s-failure'), vat:numv('s-vat'), low:numv('s-low'), delivery:numv('s-delivery'), payAdj:Math.min(100, Math.max(0, numv('s-payadj'))), purgeG:numv('s-purge'), packs:readStock('sp'), shopOn:$('#s-shopon').checked, shopDays:[0,1,2,3,4,5,6].filter(d => $('#s-day-' + d).checked), shopStart:val('s-shopa') || '09:00', shopEnd:val('s-shopb') || '19:00', matPrices:mp, materials:lib, cNif:val('s-nif').trim(), cPhone:val('s-phone').trim(), cEmail:val('s-email').trim(), cWeb:val('s-web').trim(), cAddress:val('s-address').trim(), cIban:val('s-iban').trim(), pdfColor:val('s-color') || '#0A7470', cond:val('s-cond').trim(), logo:st.logo !== undefined ? st.logo : (s.logo || '')}); st.logo = undefined; toast('Definições guardadas.'); }catch(err){}
  }
});
document.addEventListener('input', e => {
  if (e.target.closest('#dlg') && onInput) onInput(e);
  if (e.target.id === 'f-month' && e.target.value){ st.month = e.target.value; render(); }
  if (e.target.id === 'f-part-q' || e.target.id === 'f-client-q'){
    const id = e.target.id, pos = e.target.selectionStart; st[id === 'f-part-q' ? 'partQ' : 'clientQ'] = e.target.value; render();
    const el = document.getElementById(id); if (el){ el.focus(); try{ el.setSelectionRange(pos, pos); }catch(x){} }
  }
});
document.addEventListener('change', e => {
  if (e.target.id === 'g-file' && onGcode && e.target.files.length){ const fs = [...e.target.files]; e.target.value = ''; readGcodeInto($('#g-drop').querySelector('input').multiple ? fs : fs.slice(0, 1), onGcode); }
  if (e.target.id === 'f-printer'){ st.repPrinter = e.target.value; render(); }
  if (e.target.id === 'f-part-client'){ st.partClient = e.target.value; render(); }
  if (e.target.id === 's-logo' && e.target.files[0]) readLogo(e.target.files[0]);
  if (e.target.id === 'pos-fair'){ try{ localStorage.setItem('saleFair', e.target.value); }catch(_){} render(); }
  if (e.target.id === 'pos-event'){ try{ localStorage.setItem('saleEvent', e.target.value.trim()); }catch(_){} }
  if (e.target.id === 'pos-day'){ st.saleDay = e.target.value || today(); render(); }
  if (/-fileup$/.test(e.target.id) && e.target.files.length){ const fs = [...e.target.files]; e.target.value = ''; filesUpload(e.target.id.replace(/-fileup$/, ''), fs); }
  if (/-img-file$/.test(e.target.id) && e.target.files[0]){ const f = e.target.files[0]; e.target.value = ''; readItemImage(f, e.target.id.replace(/-img-file$/, '')); }
  if (e.target.id === 'backup-file' && e.target.files[0]){ const f = e.target.files[0]; e.target.value = ''; importBackupFile(f); }
  if (e.target.id === 'm-printer'){ $('#m-task').innerHTML = maintForm.taskOpts(e.target.value).map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join(''); const p = S.printers.find(x => x.id === e.target.value); $('#m-hours').value = p ? p.hours || 0 : 0; onInput && onInput(); }
});
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { const z = e.target.closest && e.target.closest('#g-drop'); if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')){ e.preventDefault(); if (z) z.classList.add('over'); } }));
document.addEventListener('dragleave', e => { const z = e.target.closest && e.target.closest('#g-drop'); if (z && !z.contains(e.relatedTarget)) z.classList.remove('over'); });
document.addEventListener('drop', e => {
  if (!e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault();
  const z = e.target.closest && e.target.closest('#g-drop'); if (z) z.classList.remove('over');
  if (z && onGcode){ const fs = [...e.dataTransfer.files]; readGcodeInto(z.querySelector('input').multiple ? fs : fs.slice(0, 1), onGcode); }
});
$('#dlg').addEventListener('close', () => { onSubmit = onInput = onGcode = null; filesAbandon(); });

init();
