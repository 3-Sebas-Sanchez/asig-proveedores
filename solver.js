// ============================================================
// PLIM Solver — Branch & Bound

// ============================================================

"use strict";

// ── Evalúa costo total dado un assignment completo x[k][g][z] ────────────────
function evaluate(x, D) {
  const { W, S, T, h, v, d, m, i0, b0, q, c, u, Sk } = D;
  let HC = 0, BC = 0, PC = 0, SM = 0;
  const inv = {}, bo = {};

  for (let k = 1; k <= W; k++) {
    let ik = i0[k], bk = b0[k];
    for (let z = 1; z <= T; z++) {
      let rec = 0;
      for (const g of Sk[k]) rec += (x[k]?.[g]?.[z] ?? 0) * q[g][k];
      const net = ik - bk + rec - d[k][z];
      if (net >= 0) { ik = net; bk = 0; } else { bk = -net; ik = 0; }
      inv[`${k}_${z}`] = ik;
      bo[`${k}_${z}`]  = bk;
      HC += ik * h[k];
      BC += bk * v[k];
    }
  }
  for (let k = 1; k <= W; k++)
    for (const g of Sk[k])
      for (let z = 1; z <= T; z++)
        PC += (x[k]?.[g]?.[z] ?? 0) * c[g][k];

  for (let g = 1; g <= S; g++)
    for (let z = 1; z <= T; z++) {
      let active = false;
      for (let k = 1; k <= W; k++) if ((x[k]?.[g]?.[z] ?? 0) > 0) { active = true; break; }
      if (active) SM += m[g];
    }

  return { HC, BC, PC, SM, total: HC + BC + PC + SM, inv, bo };
}

// ── Verifica restricciones de capacidad ─────────────────────────────────────
function feasible(x, D) {
  const { W, S, T, q, u, p, Sk } = D;
  for (let g = 1; g <= S; g++)
    for (let z = 1; z <= T; z++) {
      let used = 0;
      for (let k = 1; k <= W; k++) used += (x[k]?.[g]?.[z] ?? 0) * u[g][k];
      if (used > p[g][z] + 1e-9) return false;
    }
  return true;
}

// ── Cota inferior (LP-relajación parcial): asume lotes fraccionarios ─────────
function lowerBound(x, fixedVars, D, currentCost) {
  // Para las variables no fijadas estimamos el mínimo costo posible
  // asumiendo que podemos satisfacer exactamente la demanda restante al menor costo/unidad
  const { W, S, T, h, v, d, m, i0, b0, q, c, u, p, Sk } = D;

  // Simular inventarios con los lotes ya fijados
  const inv = {}, bo = {};
  for (let k = 1; k <= W; k++) {
    let ik = i0[k], bk = b0[k];
    for (let z = 1; z <= T; z++) {
      let rec = 0;
      for (const g of Sk[k]) rec += (x[k]?.[g]?.[z] ?? 0) * q[g][k];
      const net = ik - bk + rec - d[k][z];
      if (net >= 0) { ik = net; bk = 0; } else { bk = -net; ik = 0; }
      inv[`${k}_${z}`] = ik;
      bo[`${k}_${z}`]  = bk;
    }
  }

  // Calcular costo mínimo adicional para satisfacer demanda insatisfecha
  let addCost = 0;
  for (let k = 1; k <= W; k++) {
    // Acumular déficit total no cubierto
    let deficit = bo[`${k}_${T}`];
    if (deficit > 0) {
      // Costo mínimo por unidad entre proveedores capaces
      const minCostPerUnit = Math.min(...Sk[k].map(g => q[g][k] > 0 ? c[g][k] / q[g][k] : Infinity));
      addCost += deficit * minCostPerUnit;
    }
  }

  return currentCost + addCost;
}

// ── Deep clone de x ──────────────────────────────────────────────────────────
function cloneX(x, D) {
  const { W, S, T } = D;
  const nx = {};
  for (let k = 1; k <= W; k++) {
    nx[k] = {};
    for (let g = 1; g <= S; g++) {
      nx[k][g] = {};
      for (let z = 1; z <= T; z++) nx[k][g][z] = x[k]?.[g]?.[z] ?? 0;
    }
  }
  return nx;
}

// ── Score compuesto para ordenar proveedores en greedy ───────────────────────
// Combina 3 criterios normalizados con pesos configurables:
//   α · (costo/unidad normalizado)
//   β · (cap_utilizada/unidad normalizado)   ← novedad
//   γ · (admin_marginal normalizado)
//
// Un score bajo = proveedor preferido.
// α=0.5 β=0.35 γ=0.15 da prioridad a costo pero penaliza proveedores que
// consumen mucha capacidad por unidad entregada.
function supplierScores(k, z, capLeft, D, alpha = 0.5, beta = 0.35, gamma = 0.15) {
  const { Sk, q, c, u, m, p } = D;
  const capable = Sk[k].filter(g => q[g][k] > 0);
  if (capable.length === 0) return {};

  // Valores brutos por proveedor
  const raw = {};
  for (const g of capable) {
    const qkg = q[g][k];
    const ukg = u[g][k];
    const ckg = c[g][k];
    const pLeft = capLeft[`${g}_${z}`] ?? 0;

    // Costo por unidad entregada
    const costPerUnit = ckg / qkg;

    // Capacidad consumida por unidad entregada (u/q).
    // Si ukg=0 el lote no consume capacidad → óptimo en este criterio.
    const capPerUnit = ukg / qkg;

    // Fracción de capacidad disponible que consume UN lote.
    // Proveedores con pLeft muy pequeño son más "escasos" → penalizar más.
    const capFraction = pLeft > 0 ? ukg / pLeft : (ukg === 0 ? 0 : Infinity);

    // Costo marginal de administración: m[g] / lotes promedio esperados.
    // Usamos una estimación simple: 1 lote como referencia.
    const adminPerLot = m[g];

    raw[g] = { costPerUnit, capPerUnit, capFraction, adminPerLot };
  }

  // Normalizar cada criterio al rango [0, 1] sobre los proveedores capaces
  const normalize = (field) => {
    const vals = capable.map(g => raw[g][field]).filter(v => isFinite(v));
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const range = max - min;
    return (g) => {
      const v = raw[g][field];
      if (!isFinite(v)) return 1; // penalizar infinito
      return range > 0 ? (v - min) / range : 0;
    };
  };

  const normCost  = normalize('costPerUnit');
  const normCap   = normalize('capPerUnit');
  const normAdmin = normalize('adminPerLot');

  // Score compuesto: menor = mejor
  const scores = {};
  for (const g of capable) {
    scores[g] = alpha * normCost(g) + beta * normCap(g) + gamma * normAdmin(g);
  }
  return scores;
}

// ── Solución inicial greedy mejorada (cota superior inicial) ─────────────────
// Estrategia multi-criterio por período: en cada z y k elige el proveedor con
// mejor score compuesto (costo/unidad + cap_utilizada/unidad + admin),
// recalculando el score dinámicamente según la capacidad que queda disponible.
function greedySolution(D) {
  const { W, S, T, d, i0, b0, q, c, u, p, Sk } = D;

  // Inicializar asignación
  const x = {};
  for (let k = 1; k <= W; k++) {
    x[k] = {};
    for (let g = 1; g <= S; g++) {
      x[k][g] = {};
      for (let z = 1; z <= T; z++) x[k][g][z] = 0;
    }
  }

  // Capacidad restante por (g, z)
  const capLeft = {};
  for (let g = 1; g <= S; g++)
    for (let z = 1; z <= T; z++) capLeft[`${g}_${z}`] = p[g][z];

  // Estado de inventario y backorder
  const ik = {}, bk = {};
  for (let k = 1; k <= W; k++) { ik[k] = i0[k]; bk[k] = b0[k]; }

  for (let z = 1; z <= T; z++) {
    // ── Paso 1: calcular scores DINÁMICOS con capacidad actual ──────────────
    // Los scores se recalculan por período porque la capacidad restante cambia.
    const scores = {};
    for (let k = 1; k <= W; k++) {
      scores[k] = supplierScores(k, z, capLeft, D);
    }

    // ── Paso 2: ordenar artículos por urgencia (mayor déficit relativo) ──────
    // Artículos con más backorder acumulado se atienden primero.
    const artOrder = Array.from({ length: W }, (_, i) => i + 1)
        .sort((a, b) => {
          const urgA = (d[a][z] + bk[a]) / (ik[a] + 1);
          const urgB = (d[b][z] + bk[b]) / (ik[b] + 1);
          return urgB - urgA; // mayor urgencia primero
        });

    // ── Paso 3: asignar lotes ─────────────────────────────────────────────
    for (const k of artOrder) {
      let need = d[k][z] + bk[k] - ik[k];

      if (need <= 0) {
        // Sin necesidad neta, actualizar inventario
        const net = ik[k] - bk[k] - d[k][z];
        if (net >= 0) { ik[k] = net; bk[k] = 0; }
        else { bk[k] = -net; ik[k] = 0; }
        continue;
      }

      // Ordenar proveedores capaces por score compuesto (menor = mejor)
      const kScores = scores[k];
      const ranked  = [...Sk[k]]
          .filter(g => q[g][k] > 0)
          .sort((a, b) => (kScores[a] ?? 1) - (kScores[b] ?? 1));

      for (const g of ranked) {
        if (need <= 0) break;
        const qkg = q[g][k];
        const ukg = u[g][k];
        if (qkg <= 0) continue;

        const capDisp  = capLeft[`${g}_${z}`];
        const maxByCap = ukg > 0 ? Math.floor(capDisp / ukg) : 99999;
        const needLots = Math.ceil(need / qkg);
        const assign   = Math.min(needLots, maxByCap);

        if (assign > 0) {
          x[k][g][z]          += assign;
          capLeft[`${g}_${z}`] -= assign * ukg;
          need                 -= assign * qkg;
        }
      }

      // ── Paso 4: actualizar inventario ──────────────────────────────────
      let rec = 0;
      for (const g of Sk[k]) rec += x[k][g][z] * q[g][k];
      const net = ik[k] - bk[k] + rec - d[k][z];
      if (net >= 0) { ik[k] = net; bk[k] = 0; }
      else          { bk[k] = -net; ik[k] = 0; }
    }
  }

  return x;
}

// ── Múltiples arranques greedy con pesos aleatorios (diversificación) ─────────
// Genera varias soluciones greedy variando α, β, γ y devuelve la mejor factible.
function multiStartGreedy(D, runs = 6) {
  // Configuraciones de pesos (α=costo, β=cap, γ=admin)
  const configs = [
    [0.50, 0.35, 0.15],  // balanceado (default)
    [0.80, 0.15, 0.05],  // fuerte énfasis en costo
    [0.30, 0.60, 0.10],  // fuerte énfasis en capacidad
    [0.40, 0.40, 0.20],  // costo-cap equilibrado
    [0.60, 0.20, 0.20],  // costo prioritario, resto igual
    [0.20, 0.70, 0.10],  // máximo énfasis capacidad
  ].slice(0, runs);

  let bestCost = Infinity;
  let bestX    = null;
  let bestEv   = null;

  for (const [alpha, beta, gamma] of configs) {
    // Inyectar pesos temporalmente en supplierScores vía closure
    const xCandidate = greedyWithWeights(D, alpha, beta, gamma);
    if (!feasible(xCandidate, D)) continue;
    const ev = evaluate(xCandidate, D);
    if (ev.total < bestCost) {
      bestCost = ev.total;
      bestX    = xCandidate;
      bestEv   = ev;
    }
  }

  return { x: bestX, ev: bestEv };
}

// ── Greedy parametrizable (usado por multiStartGreedy) ───────────────────────
function greedyWithWeights(D, alpha, beta, gamma) {
  const { W, S, T, d, i0, b0, q, u, p, Sk } = D;

  const x = {};
  for (let k = 1; k <= W; k++) {
    x[k] = {};
    for (let g = 1; g <= S; g++) {
      x[k][g] = {};
      for (let z = 1; z <= T; z++) x[k][g][z] = 0;
    }
  }

  const capLeft = {};
  for (let g = 1; g <= S; g++)
    for (let z = 1; z <= T; z++) capLeft[`${g}_${z}`] = p[g][z];

  const ik = {}, bk = {};
  for (let k = 1; k <= W; k++) { ik[k] = i0[k]; bk[k] = b0[k]; }

  for (let z = 1; z <= T; z++) {
    const scores = {};
    for (let k = 1; k <= W; k++)
      scores[k] = supplierScores(k, z, capLeft, D, alpha, beta, gamma);

    const artOrder = Array.from({ length: W }, (_, i) => i + 1)
        .sort((a, b) => {
          const urgA = (d[a][z] + bk[a]) / (ik[a] + 1);
          const urgB = (d[b][z] + bk[b]) / (ik[b] + 1);
          return urgB - urgA;
        });

    for (const k of artOrder) {
      let need = d[k][z] + bk[k] - ik[k];

      if (need <= 0) {
        const net = ik[k] - bk[k] - d[k][z];
        if (net >= 0) { ik[k] = net; bk[k] = 0; }
        else { bk[k] = -net; ik[k] = 0; }
        continue;
      }

      const kScores = scores[k];
      const ranked  = [...Sk[k]]
          .filter(g => q[g][k] > 0)
          .sort((a, b) => (kScores[a] ?? 1) - (kScores[b] ?? 1));

      for (const g of ranked) {
        if (need <= 0) break;
        const qkg    = q[g][k];
        const ukg    = u[g][k];
        if (qkg <= 0) continue;
        const maxCap = ukg > 0 ? Math.floor(capLeft[`${g}_${z}`] / ukg) : 99999;
        const assign = Math.min(Math.ceil(need / qkg), maxCap);
        if (assign > 0) {
          x[k][g][z]          += assign;
          capLeft[`${g}_${z}`] -= assign * ukg;
          need                 -= assign * qkg;
        }
      }

      let rec = 0;
      for (const g of Sk[k]) rec += x[k][g][z] * q[g][k];
      const net = ik[k] - bk[k] + rec - d[k][z];
      if (net >= 0) { ik[k] = net; bk[k] = 0; }
      else          { bk[k] = -net; ik[k] = 0; }
    }
  }

  return x;
}

// ── Genera lista ordenada de variables a ramificar ───────────────────────────
function getVariables(D) {
  const { W, S, T, Sk, q } = D;
  const vars = [];
  for (let z = 1; z <= T; z++)
    for (let k = 1; k <= W; k++)
      for (const g of Sk[k])
        if (q[g][k] > 0) vars.push({ k, g, z });
  return vars;
}

// ── Máximo de lotes posibles para (k,g,z) dado estado actual ─────────────────
function maxLots(k, g, z, x, D) {
  const { q, u, p, Sk, d, i0, b0, T } = D;
  // Por capacidad
  let used = 0;
  for (let kk = 1; kk <= D.W; kk++) used += (x[kk]?.[g]?.[z] ?? 0) * u[g][kk];
  const byCapacity = u[g][k] > 0 ? Math.floor((p[g][z] - used) / u[g][k]) : 999;

  // Por demanda total restante en horizonte (cota práctica)
  let totalDem = 0;
  for (let zz = z; zz <= T; zz++) totalDem += d[k][zz];
  const byDemand = Math.ceil(totalDem / q[g][k]) + 2;

  return Math.max(0, Math.min(byCapacity, byDemand));
}

// ══════════════════════════════════════════════════════════════════════════════
// BRANCH & BOUND PRINCIPAL
// ══════════════════════════════════════════════════════════════════════════════
function branchAndBound(D, opts = {}) {
  const {
    timeLimit    = 30000,   // ms
    nodeLimit    = 50000,   // nodos máximos
    onProgress   = null,    // callback(info)
    onSolution   = null,    // callback cuando mejora
  } = opts;

  const vars      = getVariables(D);
  const nVars     = vars.length;
  const startTime = Date.now();
  let   nodes     = 0;
  let   bestCost  = Infinity;
  let   bestX     = null;
  let   bestCosts = null;

  // Solución inicial: multi-arranque greedy con diferentes pesos α,β,γ
  const { x: x0, ev: ev0 } = multiStartGreedy(D, 6);
  if (x0 && ev0) {
    bestCost  = ev0.total;
    bestX     = cloneX(x0, D);
    bestCosts = ev0;
    if (onSolution) onSolution({ x: bestX, costs: bestCosts, type: 'greedy' });
  }

  // Poda por cota si no hay solución greedy válida
  if (bestCost === Infinity) bestCost = 1e12;

  // Pila de nodos: { x, varIdx, cost }
  // Empezamos con todos en 0
  const x0empty = {};
  for (let k = 1; k <= D.W; k++) {
    x0empty[k] = {};
    for (let g = 1; g <= D.S; g++) {
      x0empty[k][g] = {};
      for (let z = 1; z <= D.T; z++) x0empty[k][g][z] = 0;
    }
  }

  const stack = [{ x: x0empty, varIdx: 0 }];
  let   pruned = 0, improved = 0;

  while (stack.length > 0 && nodes < nodeLimit && (Date.now() - startTime) < timeLimit) {
    nodes++;
    const { x, varIdx } = stack.pop();

    if (varIdx >= nVars) {
      // Nodo hoja: evaluar solución completa
      if (feasible(x, D)) {
        const ev = evaluate(x, D);
        if (ev.total < bestCost - 0.01) {
          bestCost  = ev.total;
          bestX     = cloneX(x, D);
          bestCosts = ev;
          improved++;
          if (onSolution) onSolution({ x: bestX, costs: bestCosts, type: 'bnb', nodes, improved });
        }
      }
      continue;
    }

    const { k, g, z } = vars[varIdx];
    const maxL = maxLots(k, g, z, x, D);

    // Ramificar de mayor a menor (best-first heurístico: probar 0 primero para podar)
    // Estrategia: primero la rama que parece más prometedora (0 lotes → menos costo)
    // pero también explorar valores positivos con poda
    for (let lots = 0; lots <= maxL; lots++) {
      const nx = cloneX(x, D);
      nx[k][g][z] = lots;

      // Cota inferior del subárbol
      const ev = evaluate(nx, D);
      const lb = ev.total; // costo parcial (subestima porque no hay backorder futuro calculado)

      // Poda: si costo parcial ya supera el mejor, descartar
      if (lb >= bestCost) { pruned++; continue; }

      // Verificar capacidad parcial
      let capOk = true;
      let used = 0;
      for (let kk = 1; kk <= D.W; kk++) used += (nx[kk]?.[g]?.[z] ?? 0) * D.u[g][kk];
      if (used > D.p[g][z] + 1e-9) { capOk = false; }
      if (!capOk) { pruned++; continue; }

      stack.push({ x: nx, varIdx: varIdx + 1 });
    }

    // Reporte de progreso cada 500 nodos
    if (nodes % 500 === 0 && onProgress)
      onProgress({ nodes, pruned, improved, bestCost, elapsed: Date.now() - startTime, stackSize: stack.length });
  }

  const elapsed  = Date.now() - startTime;
  const optimal  = stack.length === 0 && nodes < nodeLimit;

  return {
    x:        bestX,
    costs:    bestCosts,
    nodes,
    pruned,
    improved,
    elapsed,
    optimal,
    timedOut: elapsed >= timeLimit,
    nodeOut:  nodes >= nodeLimit,
  };
}

// ── Exportar ─────────────────────────────────────────────────────────────────
if (typeof module !== 'undefined') module.exports = { branchAndBound, evaluate, greedySolution, multiStartGreedy, supplierScores };