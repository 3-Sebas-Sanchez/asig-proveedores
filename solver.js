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
// Combina 4 criterios normalizados con pesos configurables:
//   α · (costo neto/unidad normalizado)
//   β · (cap_utilizada/unidad normalizado)
//   γ · (admin_marginal normalizado)
//   δ · (backorder evitado normalizado)
//
// Un score bajo = proveedor preferido. El costo neto descuenta la penalización
// de backorder que un lote ayuda a evitar; así, cuando v[k] es alto, el greedy
// prefiere lotes/proveedores que reduzcan antes ese coste aunque sean más caros.
function estimateAvoidedBackorderCost(k, z, extraReceipt, state, D) {
  const { T, d, v } = D;
  const startInv = state?.inventory ?? 0;
  const startBo  = state?.backorder ?? 0;

  const projectPenalty = (receipt) => {
    let ik = startInv;
    let bk = startBo;
    let penalty = 0;
    for (let zz = z; zz <= T; zz++) {
      const rec = zz === z ? receipt : 0;
      const net = ik - bk + rec - d[k][zz];
      if (net >= 0) { ik = net; bk = 0; }
      else { bk = -net; ik = 0; }
      penalty += bk * v[k];
    }
    return penalty;
  };

  return Math.max(0, projectPenalty(0) - projectPenalty(extraReceipt));
}

function supplierScores(k, z, capLeft, D, alpha = 0.45, beta = 0.25, gamma = 0.10, delta = 0.20, state = null) {
  const { Sk, q, c, u, m } = D;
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

    // Ahorro estimado de backorder por unidad si se agrega un lote ahora.
    // Si no se pasa estado, se usa 0 para mantener compatibilidad con llamadas antiguas.
    const avoidedBackorderPerUnit = state
      ? estimateAvoidedBackorderCost(k, z, qkg, state, D) / qkg
      : 0;

    // Costo neto: comprar antes puede ser atractivo si evita backorders caros.
    const netCostPerUnit = costPerUnit - avoidedBackorderPerUnit;

    // Capacidad consumida por unidad entregada (u/q).
    // Si ukg=0 el lote no consume capacidad → óptimo en este criterio.
    const capPerUnit = ukg / qkg;

    // Fracción de capacidad disponible que consume UN lote.
    // Proveedores con pLeft muy pequeño son más "escasos" → penalizar más.
    const capFraction = pLeft > 0 ? ukg / pLeft : (ukg === 0 ? 0 : Infinity);

    // Costo marginal de administración: m[g] / lotes promedio esperados.
    // Usamos una estimación simple: 1 lote como referencia.
    const adminPerLot = m[g];

    raw[g] = { netCostPerUnit, capPerUnit, capFraction, adminPerLot, avoidedBackorderPerUnit };
  }

  // Normalizar cada criterio al rango [0, 1] sobre los proveedores capaces
  const normalize = (field) => {
    const vals = capable.map(g => raw[g][field]).filter(v => isFinite(v));
    if (vals.length === 0) return () => 1;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const range = max - min;
    return (g) => {
      const v = raw[g][field];
      if (!isFinite(v)) return 1; // penalizar infinito
      return range > 0 ? (v - min) / range : 0;
    };
  };

  const normNetCost = normalize('netCostPerUnit');
  const normCap     = normalize('capPerUnit');
  const normAdmin   = normalize('adminPerLot');
  const normAvoided = normalize('avoidedBackorderPerUnit');

  // Score compuesto: menor = mejor. Para backorder invertimos la normalización:
  // un mayor ahorro de backorder debe reducir el score.
  const scores = {};
  for (const g of capable) {
    const backorderScore = 1 - normAvoided(g);
    scores[g] = alpha * normNetCost(g) + beta * normCap(g) + gamma * normAdmin(g) + delta * backorderScore;
  }
  return scores;
}

function greedyTargetNeed(k, z, ik, bk, D) {
  const { T, d, h, v } = D;
  let target = bk + d[k][z] - ik;
  if (target < 0) target = 0;

  // Mirada hacia delante: si mantener una unidad hasta un período futuro es más
  // barato que sufrir su backorder, intentamos cubrir esa demanda con capacidad
  // actual. Esto es especialmente útil cuando v[k] es alto o la capacidad futura
  // puede quedar corta.
  for (let zz = z + 1; zz <= T; zz++) {
    const holdingCostUntilPeriod = h[k] * (zz - z);
    if (v[k] > holdingCostUntilPeriod) target += d[k][zz];
    else break;
  }
  return target;
}
// ── Solución inicial greedy mejorada (cota superior inicial) ─────────────────
// Estrategia multi-criterio por período: en cada z y k elige el proveedor con
// mejor score compuesto (costo neto + cap_utilizada/unidad + admin + backorder),
// recalculando el score dinámicamente según la capacidad que queda disponible.
function greedySolution(D) {
  const { W, S, T, d, i0, b0, q, c, u, p, Sk, v } = D;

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
      scores[k] = supplierScores(k, z, capLeft, D, 0.45, 0.25, 0.10, 0.20, { inventory: ik[k], backorder: bk[k] });
    }

    // ── Paso 2: ordenar artículos por urgencia económica ───────────────────
    // Artículos con mayor coste esperado de backorder se atienden primero.
    const artOrder = Array.from({ length: W }, (_, i) => i + 1)
        .sort((a, b) => {
          const urgA = greedyTargetNeed(a, z, ik[a], bk[a], D) * v[a] / (ik[a] + 1);
          const urgB = greedyTargetNeed(b, z, ik[b], bk[b], D) * v[b] / (ik[b] + 1);
          return urgB - urgA; // mayor urgencia primero
        });

    // ── Paso 3: asignar lotes ─────────────────────────────────────────────
    for (const k of artOrder) {
      let need = greedyTargetNeed(k, z, ik[k], bk[k], D);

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
// Genera varias soluciones greedy variando α, β, γ, δ y devuelve la mejor factible.
function multiStartGreedy(D, runs = 8) {
  // Configuraciones de pesos (α=costo neto, β=cap, γ=admin, δ=backorder)
  const configs = [
    [0.45, 0.25, 0.10, 0.20],  // balanceado con backorder
    [0.30, 0.20, 0.10, 0.40],  // fuerte énfasis en backorder
    [0.55, 0.15, 0.10, 0.20],  // costo neto prioritario
    [0.25, 0.45, 0.10, 0.20],  // capacidad prioritaria
    [0.35, 0.20, 0.25, 0.20],  // mayor penalización administrativa
    [0.20, 0.30, 0.10, 0.40],  // backorder + capacidad
    [0.65, 0.10, 0.05, 0.20],  // compra barata, manteniendo backorder
    [0.25, 0.15, 0.10, 0.50],  // máximo énfasis backorder
  ].slice(0, runs);

  let bestCost = Infinity;
  let bestX    = null;
  let bestEv   = null;

  for (const [alpha, beta, gamma, delta] of configs) {
    const xCandidate = greedyWithWeights(D, alpha, beta, gamma, delta);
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
function greedyWithWeights(D, alpha, beta, gamma, delta) {
  const { W, S, T, d, i0, b0, q, u, p, Sk, v } = D;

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
      scores[k] = supplierScores(k, z, capLeft, D, alpha, beta, gamma, delta, { inventory: ik[k], backorder: bk[k] });

    const artOrder = Array.from({ length: W }, (_, i) => i + 1)
        .sort((a, b) => {
          const urgA = greedyTargetNeed(a, z, ik[a], bk[a], D) * v[a] / (ik[a] + 1);
          const urgB = greedyTargetNeed(b, z, ik[b], bk[b], D) * v[b] / (ik[b] + 1);
          return urgB - urgA;
        });

    for (const k of artOrder) {
      let need = greedyTargetNeed(k, z, ik[k], bk[k], D);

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

  // Solución inicial: multi-arranque greedy con diferentes pesos α,β,γ,δ
  const { x: x0, ev: ev0 } = multiStartGreedy(D, 8);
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