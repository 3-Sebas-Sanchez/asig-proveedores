"use strict";

// ══════════════════════════════════════════════════════════════════════════════
// APP — PLIM Branch & Bound Solver
// ══════════════════════════════════════════════════════════════════════════════

const App = (() => {

  let W = 4, S = 3, T = 6;
  let solverWorker = null;
  let solving = false;

  // ── Helpers ────────────────────────────────────────────────────────────────
  const g  = id => document.getElementById(id);
  const gv = id => parseFloat(g(id)?.value) || 0;
  const sv = (id, v) => { const el = g(id); if (el) el.value = v; };
  const fmt  = n => Math.round(n).toLocaleString('es-CO');
  const fmtc = n => '$' + fmt(n);
  const pct  = (v, t) => t > 0 ? (v / t * 100).toFixed(1) + '%' : '—';

  // ── Datos del ejemplo del artículo (Tablas 1-2-3) ─────────────────────────
  const EXAMPLE = {
    W: 4, S: 3, T: 6,
    art: [
      { h: 1, v: 20, i0: 0, b0: 0, d: [100, 30, 50, 90, 40, 50] },
      { h: 2, v: 50, i0: 0, b0: 0, d: [50, 75, 40, 10, 50, 40] },
      { h: 3, v: 60, i0: 0, b0: 0, d: [120, 300, 100, 500, 80, 20] },
      { h: 1, v: 70, i0: 0, b0: 0, d: [20, 35, 20, 10, 12, 60] },
    ],
    sup: [
      { m: 400, p: [2, 2, 2.5, 2, 0, 2] },
      { m: 600, p: [1.5, 1, 3, 3, 2, 2] },
      { m: 900, p: [1, 2, 3, 2, 2, 3] },
    ],
    lots: {
      // [g][k] = {q, c, u}
      1: { 1: { q: 35, c: 1000, u: 0.6 }, 2: { q: 0, c: 0, u: 0 }, 3: { q: 90, c: 1820, u: 0.4 }, 4: { q: 0, c: 0, u: 0 } },
      2: { 1: { q: 30, c: 900, u: 1 }, 2: { q: 200, c: 2000, u: 2 }, 3: { q: 100, c: 2000, u: 1 }, 4: { q: 8, c: 90, u: 1 } },
      3: { 1: { q: 0, c: 0, u: 0 }, 2: { q: 65, c: 750, u: 0.5 }, 3: { q: 55, c: 1000, u: 0.5 }, 4: { q: 10, c: 100, u: 0.7 } },
    },
  };

  // ── Construir tablas HTML ──────────────────────────────────────────────────
  function buildTables() {
    W = parseInt(g('nW').value) || 4;
    S = parseInt(g('nS').value) || 3;
    T = parseInt(g('nT').value) || 6;
    buildT1(); buildT2(); buildT3();
  }

  function buildT1() {
    const periods = Array.from({ length: T }, (_, i) => i + 1);
    let html = `<table class="input-tbl"><thead><tr>
      <th>Art.</th><th>h</th><th>v</th><th>i₀</th><th>b₀</th>
      ${periods.map(z => `<th>d z=${z}</th>`).join('')}
    </tr></thead><tbody>`;
    for (let k = 1; k <= W; k++) {
      html += `<tr><td class="row-label">A${k}</td>
        <td><input type="number" id="h_${k}" value="1" min="0" step="0.1"></td>
        <td><input type="number" id="v_${k}" value="20" min="0" step="0.1"></td>
        <td><input type="number" id="i0_${k}" value="0" min="0"></td>
        <td><input type="number" id="b0_${k}" value="0" min="0"></td>
        ${periods.map(z => `<td><input type="number" id="d_${k}_${z}" value="50" min="0"></td>`).join('')}
      </tr>`;
    }
    html += '</tbody></table>';
    g('t1-container').innerHTML = html;
  }

  function buildT2() {
    const periods = Array.from({ length: T }, (_, i) => i + 1);
    let html = `<table class="input-tbl"><thead><tr>
      <th>Prov.</th><th>m</th>
      ${periods.map(z => `<th>p z=${z}</th>`).join('')}
    </tr></thead><tbody>`;
    for (let gg = 1; gg <= S; gg++) {
      html += `<tr><td class="row-label">P${gg}</td>
        <td><input type="number" id="m_${gg}" value="${gg === 1 ? 400 : gg === 2 ? 600 : 900}" min="0"></td>
        ${periods.map(z => `<td><input type="number" id="p_${gg}_${z}" value="${gg === 1 ? 2 : gg === 2 ? 1.5 : 1}" min="0" step="0.5"></td>`).join('')}
      </tr>`;
    }
    html += '</tbody></table>';
    g('t2-container').innerHTML = html;
  }

  function buildT3() {
    let html = '';
    for (let gg = 1; gg <= S; gg++) {
      html += `<div style="margin-bottom:10px">
        <div class="result-art-label">Proveedor P${gg}</div>
        <table class="input-tbl"><thead><tr>
          <th>Art.</th><th>q (u/lote)</th><th>c ($/lote)</th><th>u (cap/lote)</th>
        </tr></thead><tbody>`;
      for (let k = 1; k <= W; k++) {
        html += `<tr><td class="row-label">A${k}</td>
          <td><input type="number" id="q_${gg}_${k}" value="0" min="0"></td>
          <td><input type="number" id="c_${gg}_${k}" value="0" min="0"></td>
          <td><input type="number" id="u_${gg}_${k}" value="0" min="0" step="0.1"></td>
        </tr>`;
      }
      html += '</tbody></table></div>';
    }
    g('t3-container').innerHTML = html;
  }

  // ── Cargar ejemplo del artículo ────────────────────────────────────────────
  function loadExample() {
    sv('nW', EXAMPLE.W); sv('nS', EXAMPLE.S); sv('nT', EXAMPLE.T);
    W = EXAMPLE.W; S = EXAMPLE.S; T = EXAMPLE.T;
    buildT1(); buildT2(); buildT3();

    EXAMPLE.art.forEach((a, i) => {
      const k = i + 1;
      sv(`h_${k}`, a.h); sv(`v_${k}`, a.v);
      sv(`i0_${k}`, a.i0); sv(`b0_${k}`, a.b0);
      a.d.forEach((d, j) => sv(`d_${k}_${j + 1}`, d));
    });
    EXAMPLE.sup.forEach((s, i) => {
      const gg = i + 1;
      sv(`m_${gg}`, s.m);
      s.p.forEach((p, j) => sv(`p_${gg}_${j + 1}`, p));
    });
    for (let gg = 1; gg <= EXAMPLE.S; gg++) {
      for (let k = 1; k <= EXAMPLE.W; k++) {
        const lot = EXAMPLE.lots[gg]?.[k] || { q: 0, c: 0, u: 0 };
        sv(`q_${gg}_${k}`, lot.q);
        sv(`c_${gg}_${k}`, lot.c);
        sv(`u_${gg}_${k}`, lot.u);
      }
    }
  }

  // ── Leer datos de la UI ────────────────────────────────────────────────────
  function readData() {
    const h = {}, v = {}, i0 = {}, b0 = {}, d = {};
    for (let k = 1; k <= W; k++) {
      h[k] = gv(`h_${k}`); v[k] = gv(`v_${k}`);
      i0[k] = gv(`i0_${k}`); b0[k] = gv(`b0_${k}`);
      d[k] = {};
      for (let z = 1; z <= T; z++) d[k][z] = gv(`d_${k}_${z}`);
    }
    const m = {}, p = {}, q = {}, c = {}, u = {};
    for (let gg = 1; gg <= S; gg++) {
      m[gg] = gv(`m_${gg}`);
      p[gg] = {}; q[gg] = {}; c[gg] = {}; u[gg] = {};
      for (let z = 1; z <= T; z++) p[gg][z] = gv(`p_${gg}_${z}`);
      for (let k = 1; k <= W; k++) {
        q[gg][k] = gv(`q_${gg}_${k}`);
        c[gg][k] = gv(`c_${gg}_${k}`);
        u[gg][k] = gv(`u_${gg}_${k}`);
      }
    }
    // Sk: proveedores capaces por artículo
    const Sk = {};
    for (let k = 1; k <= W; k++) {
      Sk[k] = [];
      for (let gg = 1; gg <= S; gg++) if (q[gg][k] > 0) Sk[k].push(gg);
    }
    return { W, S, T, h, v, i0, b0, d, m, p, q, c, u, Sk };
  }

  // ── Tabs ───────────────────────────────────────────────────────────────────
  function showTab(tab) {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    g(`tab-${tab}`).classList.add('active');
    document.querySelectorAll('.tabs .tab').forEach(t => {
      if (t.getAttribute('onclick') === `App.showTab('${tab}')`) t.classList.add('active');
    });
  }

  // ── Actualizar barra de progreso ───────────────────────────────────────────
  function updateProgress(info) {
    const { nodes, pruned, improved, bestCost, elapsed, stackSize } = info;
    const nodeLimit = gv('nodeLimit');
    const pct = Math.min(100, (nodes / nodeLimit) * 100);
    g('progBar').style.width = pct + '%';
    g('progInfo').textContent = `${nodes.toLocaleString()} nodos · ${(elapsed / 1000).toFixed(1)}s`;
    const log = g('progLog');
    const line = document.createElement('div');
    line.textContent = `[${(elapsed / 1000).toFixed(2)}s] nodos=${nodes.toLocaleString()} podados=${pruned.toLocaleString()} mejoras=${improved} pila=${(stackSize||0).toLocaleString()} mejor=${bestCost < 1e11 ? fmtc(bestCost) : '—'}`;
    log.appendChild(line);
    log.scrollTop = log.scrollHeight;
  }

  // ── Actualizar cuando mejora la solución ──────────────────────────────────
  function onNewSolution(info) {
    const { costs, type, nodes, improved } = info;
    if (!costs) return;
    const { HC, BC, PC, SM, total } = costs;
    g('mv-total').textContent = fmtc(total);
    g('mv-pc').textContent    = fmtc(PC);
    g('mv-hc').textContent    = fmtc(HC);
    g('mv-bc').textContent    = fmtc(BC);
    g('mv-sm').textContent    = fmtc(SM);
    g('mt-pc').textContent    = pct(PC, total);
    g('mt-hc').textContent    = pct(HC, total);
    g('mt-bc').textContent    = pct(BC, total);
    g('mt-sm').textContent    = pct(SM, total);
    if (nodes !== undefined) g('mv-nodes').textContent = nodes.toLocaleString();
    g('metricsGrid').style.display = 'grid';

    if (type === 'bnb') {
      const log = g('progLog');
      const line = document.createElement('div');
      line.className = 'log-improve';
      line.textContent = `★ Nueva solución: ${fmtc(total)} (mejora #${improved})`;
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
    }
  }

  // ── Resolver ──────────────────────────────────────────────────────────────
  function solve() {
    if (solving) return;

    // Validar que los inputs existen
    const t1 = g('t1-container');
    if (!t1 || t1.querySelector('input') === null) {
      alert('Primero genere las tablas con los datos.');
      return;
    }

    const D = readData();

    // Validar Sk
    for (let k = 1; k <= W; k++) {
      if (D.Sk[k].length === 0) {
        alert(`El artículo A${k} no tiene ningún proveedor capaz (todos q=0). Revise la Tabla 3.`);
        return;
      }
    }

    solving = true;
    const btn = g('solveBtn');
    btn.disabled = true;
    btn.classList.add('running');
    btn.querySelector('span:last-child').textContent = 'Resolviendo…';
    btn.querySelector('.solve-icon').innerHTML = '<span class="spinner"></span>';

    g('resultTables').style.display = 'none';
    g('metricsGrid').style.display  = 'none';
    g('bnbProgress').style.display  = 'block';
    g('progBar').style.width        = '0%';
    g('progLog').innerHTML          = '';
    g('progInfo').textContent       = 'iniciando…';

    g('solverStatus').innerHTML = `
      <div class="status-running" style="padding:20px;width:100%">
        <div class="status-badge badge-run"><span class="spinner"></span> Branch &amp; Bound en ejecución</div>
        <div class="status-detail" style="margin-top:8px">
          Explorando árbol de soluciones — <strong>w=${W} · s=${S} · t=${T}</strong>
        </div>
      </div>`;

    const timeLimit = (gv('timeLimit') || 20) * 1000;
    const nodeLimit = gv('nodeLimit') || 30000;

    // Ejecutar B&B en timeout para no bloquear UI
    setTimeout(() => {
      try {
        const result = branchAndBound(D, {
          timeLimit,
          nodeLimit,
          onProgress: updateProgress,
          onSolution: onNewSolution,
        });
        finishSolve(result, D);
      } catch (err) {
        console.error(err);
        finishSolve(null, D, err.message);
      }
    }, 50);
  }

  // ── Finalizar resolución ───────────────────────────────────────────────────
  function finishSolve(result, D, errMsg) {
    solving = false;
    const btn = g('solveBtn');
    btn.disabled = false;
    btn.classList.remove('running');
    btn.querySelector('span:last-child').textContent = 'Resolver con B&B';
    btn.querySelector('.solve-icon').innerHTML = '▶';

    if (errMsg || !result || !result.x) {
      g('solverStatus').innerHTML = `
        <div class="status-done-ok" style="padding:20px;width:100%">
          <div class="status-badge badge-warn">⚠ Sin solución factible</div>
          <div class="status-detail" style="margin-top:8px">${errMsg || 'No se encontró solución. Verifique los datos.'}</div>
        </div>`;
      g('bnbProgress').style.display = 'none';
      return;
    }

    const { x, costs, nodes, pruned, improved, elapsed, optimal, timedOut, nodeOut } = result;
    const { HC, BC, PC, SM, total, inv, bo } = costs;

    // Estado final
    let badgeClass = optimal ? 'badge-ok' : 'badge-warn';
    let badgeText  = optimal ? '✓ Óptimo global encontrado' : timedOut ? '⏱ Tiempo agotado — mejor solución encontrada' : '⬡ Límite de nodos alcanzado';
    g('solverStatus').innerHTML = `
      <div class="status-done-ok" style="padding:20px;width:100%;animation:fadeIn .3s ease">
        <div class="status-badge ${badgeClass}">${badgeText}</div>
        <div class="status-detail" style="margin-top:8px">
          <strong>${nodes.toLocaleString()}</strong> nodos explorados ·
          <strong>${pruned.toLocaleString()}</strong> podados ·
          <strong>${improved}</strong> mejoras ·
          <strong>${(elapsed / 1000).toFixed(2)}s</strong>
        </div>
      </div>`;

    // Métricas finales
    g('mv-total').textContent  = fmtc(total);
    g('mv-pc').textContent     = fmtc(PC);
    g('mv-hc').textContent     = fmtc(HC);
    g('mv-bc').textContent     = fmtc(BC);
    g('mv-sm').textContent     = fmtc(SM);
    g('mt-pc').textContent     = pct(PC, total);
    g('mt-hc').textContent     = pct(HC, total);
    g('mt-bc').textContent     = pct(BC, total);
    g('mt-sm').textContent     = pct(SM, total);
    g('mv-nodes').textContent  = nodes.toLocaleString();
    g('mv-pruned').textContent = pruned.toLocaleString();
    g('mt-status').textContent = optimal ? 'óptimo global' : 'mejor encontrado';
    g('mt-time').textContent   = (elapsed / 1000).toFixed(2) + 's';
    g('metricsGrid').style.display = 'grid';

    // Ocultar progreso
    g('bnbProgress').style.display = 'none';

    // Renderizar tablas
    renderResults(x, costs, D);
    g('resultTables').style.display = 'block';
    g('resultTables').classList.add('fade-in');
  }

  // ── Renderizar tablas de resultados ────────────────────────────────────────
  function renderResults(x, costs, D) {
    const { W, S, T, Sk, q, c } = D;
    const { inv, bo } = costs;
    const periods = Array.from({ length: T }, (_, i) => i + 1);

    // ── Tabla de asignación x_kgz ──────────────────────────────────────────
    let assignHtml = '';
    for (let k = 1; k <= W; k++) {
      assignHtml += `<div class="result-block">
        <div class="result-art-label">Artículo A${k}  ·  Sk = { ${Sk[k].map(g => 'P' + g).join(', ')} }</div>
        <div class="result-tbl-wrap"><table class="result-tbl">
          <thead><tr>
            <th class="th-art">Proveedor</th>
            ${periods.map(z => `<th>z=${z}</th>`).join('')}
            <th>Total lotes</th>
            <th>Unidades</th>
            <th>Costo PC</th>
          </tr></thead><tbody>`;

      for (let gg = 1; gg <= S; gg++) {
        const inSk = Sk[k].includes(gg);
        const row  = periods.map(z => x[k]?.[gg]?.[z] ?? 0);
        const tot  = row.reduce((a, b) => a + b, 0);
        const units = tot * (q[gg][k] || 0);
        const pcost = tot * (c[gg][k] || 0);

        assignHtml += `<tr class="${inSk ? '' : 'row-nosk'}">
          <td class="row-lbl ${inSk ? 'row-sk' : ''}">${inSk ? '▸' : '·'} P${gg}</td>
          ${row.map(v => v > 0
            ? `<td class="td-pos">${v}</td>`
            : `<td class="td-zero">—</td>`).join('')}
          <td class="${tot > 0 ? 'td-pos' : 'td-zero'}">${tot || '—'}</td>
          <td class="${units > 0 ? 'td-pos' : 'td-zero'}">${units > 0 ? units.toLocaleString() : '—'}</td>
          <td class="${pcost > 0 ? 'td-pos' : 'td-zero'}">${pcost > 0 ? fmtc(pcost) : '—'}</td>
        </tr>`;
      }
      assignHtml += '</tbody></table></div></div>';
    }
    g('assignmentTable').innerHTML = assignHtml;

    // ── Tabla inventario / backorder ───────────────────────────────────────
    let invHtml = `<div class="result-tbl-wrap"><table class="result-tbl">
      <thead><tr>
        <th class="th-art">Artículo</th>
        <th>Componente</th>
        ${periods.map(z => `<th>z=${z}</th>`).join('')}
        <th>Costo</th>
      </tr></thead><tbody>`;

    const { h, v } = D;
    for (let k = 1; k <= W; k++) {
      const iVals = periods.map(z => inv[`${k}_${z}`] ?? 0);
      const bVals = periods.map(z => bo[`${k}_${z}`]  ?? 0);
      const hc = iVals.reduce((a, v2) => a + v2, 0) * h[k];
      const bc = bVals.reduce((a, v2) => a + v2, 0) * v[k];

      invHtml += `<tr>
        <td class="row-lbl row-sk" rowspan="2">A${k}</td>
        <td style="color:var(--text2);font-size:10px">Inventario</td>
        ${iVals.map(v2 => v2 > 0
          ? `<td class="td-pos">${v2 % 1 === 0 ? v2 : v2.toFixed(1)}</td>`
          : `<td class="td-zero">0</td>`).join('')}
        <td class="td-pos">${fmtc(hc)}</td>
      </tr><tr>
        <td style="color:var(--amber);font-size:10px">Backorder</td>
        ${bVals.map(v2 => v2 > 0
          ? `<td class="td-warn">${v2 % 1 === 0 ? v2 : v2.toFixed(1)}</td>`
          : `<td class="td-zero">0</td>`).join('')}
        <td class="${bc > 0 ? 'td-warn' : 'td-zero'}">${bc > 0 ? fmtc(bc) : '—'}</td>
      </tr>`;
    }
    invHtml += '</tbody></table></div>';
    g('invTable').innerHTML = invHtml;

    // ── Tabla proveedores activos a_gz ─────────────────────────────────────
    let activeHtml = `<div class="result-tbl-wrap"><table class="result-tbl">
      <thead><tr>
        <th class="th-art">Proveedor</th>
        ${periods.map(z => `<th>z=${z}</th>`).join('')}
        <th>Períodos activos</th>
        <th>Costo SM</th>
      </tr></thead><tbody>`;

    const { m } = D;
    for (let gg = 1; gg <= S; gg++) {
      const acts = periods.map(z => {
        for (let k = 1; k <= W; k++) if ((x[k]?.[gg]?.[z] ?? 0) > 0) return true;
        return false;
      });
      const nAct = acts.filter(Boolean).length;
      const sm   = nAct * m[gg];

      activeHtml += `<tr>
        <td class="row-lbl row-sk">P${gg}</td>
        ${acts.map(a => a
          ? `<td><span class="active-dot"></span></td>`
          : `<td><span class="inactive-dot"></span></td>`).join('')}
        <td class="${nAct > 0 ? 'td-pos' : 'td-zero'}">${nAct}</td>
        <td class="${sm > 0 ? 'td-pos' : 'td-zero'}">${sm > 0 ? fmtc(sm) : '—'}</td>
      </tr>`;
    }
    activeHtml += '</tbody></table></div>';
    g('activeTable').innerHTML = activeHtml;
  }

  // ── API pública ────────────────────────────────────────────────────────────
  return { buildTables, loadExample, showTab, solve };

})();

// Cargar ejemplo al inicio
window.addEventListener('load', () => App.loadExample());
