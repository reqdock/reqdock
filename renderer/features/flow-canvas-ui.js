(function () {
  'use strict';

  function app() { return window.CDO?.app || null; }
  function engine() { return window.CDO?.flowEngine || null; }
  function toast(msg, type) {
    if (typeof window.CDO?.uiToast?.show === 'function') {
      window.CDO.uiToast.show(msg, type);
    }
  }
  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function collectAllRequests() {
    const map = new Map();
    const cols = app()?.state?.collections || [];
    function walk(items, prefix) {
      for (const item of items || []) {
        if (!item) continue;
        if (item.type === 'folder' || Array.isArray(item.items)) {
          walk(item.items || [], prefix ? `${prefix} / ${item.name}` : (item.name || ''));
        } else if (item.id) {
          map.set(item.id, {
            ...item,
            _displayLabel: prefix ? `${prefix} / ${item.name || item.url || item.id}` : (item.name || item.url || item.id)
          });
        }
      }
    }
    for (const col of cols) {
      walk(col.items || [], col.name || '');
    }
    return map;
  }

  function createDefaultFlow() {
    return {
      kind: 'reqdock-flow',
      version: 1,
      id: `flow_${Date.now()}`,
      name: 'Novo Fluxo E2E',
      nodes: [
        { id: 'n1', type: 'request', requestId: '', label: '1. Request Inicial', x: 80, y: 120 },
        { id: 'n2', type: 'condition', label: 'Status == 200?', x: 360, y: 120, source: '@n1.status', operator: '==', target: '200' }
      ],
      edges: [
        { from: 'n1', port: 'out', to: 'n2' }
      ]
    };
  }

  function initFlowCanvasUI() {
    const actions = document.getElementById('toolsMenuSlot') || document.getElementById('workspaceMenuSlot') || document.querySelector('.topbar-actions');
    if (!actions || document.getElementById('btnOpenFlowCanvasModal')) return;


    const btn = document.createElement('button');
    btn.id = 'btnOpenFlowCanvasModal';
    btn.type = 'button';
    btn.className = 'btn-secondary';
    btn.innerHTML = `${window.CDO?.icons?.svg?.('git-branch', 14) || ''} Flow Canvas`;
    btn.title = 'Editor visual de fluxos E2E (.flow.reqdock)';
    actions.appendChild(btn);

    document.body.insertAdjacentHTML('beforeend', `
      <div id="flowCanvasModal" class="modal-backdrop hidden">
        <div class="modal modal-large">
          <div class="modal-header">
            <h3>Visual Flow Canvas (.flow.reqdock)</h3>
            <button id="btnCloseFlowCanvasModal" class="btn-icon" type="button" aria-label="Fechar">${window.CDO?.icons?.svg?.('x') || ''}</button>
          </div>
          <div class="modal-body">
            <div class="flow-toolbar">
              <input id="flowNameInput" class="text-input s-maxw-220" placeholder="Nome do fluxo" />
              <button id="btnFlowAddRequest" class="btn-small" type="button">+ Request</button>
              <button id="btnFlowAddCondition" class="btn-small" type="button">+ If/Else</button>
              <button id="btnFlowAddForeach" class="btn-small" type="button">+ For-Each</button>
              <button id="btnFlowAddDelay" class="btn-small" type="button">+ Delay</button>
              <button id="btnFlowAddSql" class="btn-small" type="button">+ SQL Assert</button>
              <span class="s-flex-1"></span>
              <button id="btnFlowRun" class="btn-send s-h-30" type="button">Executar</button>
              <button id="btnFlowExport" class="btn-small" type="button">${window.CDO?.icons?.svg?.('download') || ''} Exportar .flow.reqdock</button>
              <button id="btnFlowImport" class="btn-small" type="button">Importar .flow.reqdock</button>
              <input id="flowImportFileInput" type="file" accept=".flow.reqdock,.flow.ovo,.json" class="hidden" />
            </div>
            <div class="flow-workspace">
              <div id="flowCanvasWrap" class="flow-canvas-wrap">
                <div id="flowCanvasStage" class="flow-canvas-stage">
                  <svg id="flowSvgLayer" class="flow-svg-layer"></svg>
                  <div id="flowNodesLayer"></div>
                </div>
              </div>
              <div id="flowInspector" class="flow-inspector"></div>
            </div>
            <div class="flow-log">
              <span id="flowStatusText">Pronto. Clique em uma porta de saída e depois na entrada de outro bloco para conectar.</span>
              <span id="flowSummaryText"></span>
            </div>
          </div>
        </div>
      </div>
    `);

    const modal = document.getElementById('flowCanvasModal');
    const stage = document.getElementById('flowCanvasStage');
    const svgLayer = document.getElementById('flowSvgLayer');
    const nodesLayer = document.getElementById('flowNodesLayer');
    const inspectorEl = document.getElementById('flowInspector');
    const nameInput = document.getElementById('flowNameInput');
    const statusText = document.getElementById('flowStatusText');
    const summaryText = document.getElementById('flowSummaryText');
    const importInput = document.getElementById('flowImportFileInput');

    let flowDoc = createDefaultFlow();
    let selectedNodeId = flowDoc.nodes[0]?.id || null;
    let pendingEdge = null; // { from, port }
    let nodeStatuses = {};

    function nextNodeId() {
      let idx = flowDoc.nodes.length + 1;
      while (flowDoc.nodes.some((n) => n.id === `n${idx}`)) idx += 1;
      return `n${idx}`;
    }

    function getOutputPorts(node) {
      if (node.type === 'condition') return ['true', 'false'];
      if (node.type === 'foreach') return ['body', 'out'];
      return ['out'];
    }

    function getPortAnchor(node, port, isInput) {
      const x = Number(node.x) || 0;
      const y = Number(node.y) || 0;
      if (isInput) return { x, y: y + 40 };
      const ports = getOutputPorts(node);
      const idx = Math.max(0, ports.indexOf(port || 'out'));
      const offsetY = ports.length === 1 ? 40 : 28 + idx * 24;
      return { x: x + 200, y: y + offsetY };
    }

    function renderEdges() {
      const nodeMap = new Map(flowDoc.nodes.map((n) => [n.id, n]));
      let svgHtml = `
        <defs>
          <marker id="flowArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,0 L8,4 L0,8 Z" fill="var(--text-muted)"></path>
          </marker>
        </defs>
      `;
      flowDoc.edges.forEach((edge, idx) => {
        const fromNode = nodeMap.get(edge.from);
        const toNode = nodeMap.get(edge.to);
        if (!fromNode || !toNode) return;
        const p1 = getPortAnchor(fromNode, edge.port, false);
        const p2 = getPortAnchor(toNode, 'in', true);
        const dx = Math.max(50, Math.abs(p2.x - p1.x) * 0.5);
        const d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2 - 6;
        svgHtml += `<path class="flow-edge-path" data-edge-idx="${idx}" d="${d}" marker-end="url(#flowArrow)" title="Clique para remover conexão"></path>`;
        if (edge.port && edge.port !== 'out') {
          svgHtml += `<text class="flow-edge-label" x="${midX}" y="${midY}">${esc(edge.port)}</text>`;
        }
      });
      svgLayer.innerHTML = svgHtml;

      svgLayer.querySelectorAll('.flow-edge-path').forEach((pathEl) => {
        pathEl.addEventListener('click', () => {
          const idx = Number(pathEl.dataset.edgeIdx);
          if (!Number.isNaN(idx)) {
            flowDoc.edges.splice(idx, 1);
            renderEdges();
          }
        });
      });
    }

    function renderInspector() {
      const node = flowDoc.nodes.find((n) => n.id === selectedNodeId);
      if (!node) {
        inspectorEl.innerHTML = '<div class="s-fs-xs s-c-secondary">Selecione um bloco no canvas para editar.</div>';
        return;
      }

      const requests = collectAllRequests();
      let specificHtml = '';

      if (node.type === 'request') {
        const options = ['<option value="">-- Selecione uma Request --</option>'];
        for (const [id, req] of requests.entries()) {
          options.push(`<option value="${esc(id)}" ${node.requestId === id ? 'selected' : ''}>${esc(req._displayLabel)}</option>`);
        }
        specificHtml = `
          <label>Request da Collection
            <select id="inspReqId" class="text-input">${options.join('')}</select>
          </label>
          <label>Bindings (JSON)
            <textarea id="inspBindings" class="text-input" rows="3" spellcheck="false">${esc(JSON.stringify(node.bindings || {}, null, 2))}</textarea>
          </label>
        `;
      } else if (node.type === 'condition') {
        specificHtml = `
          <label>Origem (ex: @n1.status ou @n1.json.ok)
            <input id="inspSource" class="text-input" value="${esc(node.source || '')}" />
          </label>
          <label>Operador
            <select id="inspOperator" class="text-input">
              ${['==', '!=', '>', '>=', '<', '<=', 'contains', 'exists', 'regex'].map((op) =>
                `<option value="${op}" ${node.operator === op ? 'selected' : ''}>${op}</option>`
              ).join('')}
            </select>
          </label>
          <label>Alvo
            <input id="inspTarget" class="text-input" value="${esc(node.target ?? '')}" />
          </label>
        `;
      } else if (node.type === 'foreach') {
        specificHtml = `
          <label>Array (ex: @n1.json.items)
            <input id="inspItemsExpr" class="text-input" value="${esc(node.itemsExpr || '')}" />
          </label>
          <label>Variável do Item
            <input id="inspItemVar" class="text-input" value="${esc(node.itemVar || 'currentItem')}" />
          </label>
          <label>Max Iterações
            <input id="inspMaxIter" type="number" class="text-input" value="${esc(node.maxIterations ?? 100)}" />
          </label>
        `;
      } else if (node.type === 'delay') {
        specificHtml = `
          <label>Espera (ms)
            <input id="inspDelayMs" type="number" class="text-input" value="${esc(node.ms ?? 1000)}" />
          </label>
        `;
      } else if (node.type === 'sql_assert') {
        specificHtml = `
          <label>Query SQL
            <textarea id="inspSqlQuery" class="text-input" rows="3" spellcheck="false">${esc(node.query || '')}</textarea>
          </label>
          <label>Parâmetros (JSON array)
            <input id="inspSqlParams" class="text-input" spellcheck="false" value="${esc(JSON.stringify(node.params || []))}" />
          </label>
          <label>Assertions (JSON array)
            <textarea id="inspSqlAssertions" class="text-input" rows="3" spellcheck="false">${esc(JSON.stringify(node.assertions || [], null, 2))}</textarea>
          </label>
        `;
      }

      inspectorEl.innerHTML = `
        <div class="s-d-flex s-jc-space-between s-ai-center">
          <strong class="s-fs-sm">Bloco ${esc(node.id)} (${esc(node.type)})</strong>
          <button id="btnDeleteFlowNode" class="btn-small btn-danger-ghost" type="button">Remover</button>
        </div>
        <label>Rótulo
          <input id="inspLabel" class="text-input" value="${esc(node.label || '')}" />
        </label>
        ${specificHtml}
      `;

      document.getElementById('btnDeleteFlowNode')?.addEventListener('click', () => {
        flowDoc.nodes = flowDoc.nodes.filter((n) => n.id !== node.id);
        flowDoc.edges = flowDoc.edges.filter((e) => e.from !== node.id && e.to !== node.id);
        selectedNodeId = flowDoc.nodes[0]?.id || null;
        renderCanvas();
      });

      document.getElementById('inspLabel')?.addEventListener('input', (e) => {
        node.label = e.target.value;
        const el = nodesLayer.querySelector(`[data-node-id="${node.id}"] .flow-node-title`);
        if (el) el.textContent = node.label || node.id;
      });
      document.getElementById('inspReqId')?.addEventListener('change', (e) => {
        node.requestId = e.target.value;
        renderNodes();
      });
      document.getElementById('inspBindings')?.addEventListener('change', (e) => {
        try { node.bindings = JSON.parse(e.target.value || '{}'); } catch { toast('JSON inválido em bindings.', 'error'); }
      });
      document.getElementById('inspSource')?.addEventListener('input', (e) => { node.source = e.target.value; });
      document.getElementById('inspOperator')?.addEventListener('change', (e) => { node.operator = e.target.value; });
      document.getElementById('inspTarget')?.addEventListener('input', (e) => { node.target = e.target.value; });
      document.getElementById('inspItemsExpr')?.addEventListener('input', (e) => { node.itemsExpr = e.target.value; });
      document.getElementById('inspItemVar')?.addEventListener('input', (e) => { node.itemVar = e.target.value; });
      document.getElementById('inspMaxIter')?.addEventListener('input', (e) => { node.maxIterations = Number(e.target.value) || 100; });
      document.getElementById('inspDelayMs')?.addEventListener('input', (e) => { node.ms = Number(e.target.value) || 0; });
      document.getElementById('inspSqlQuery')?.addEventListener('input', (e) => { node.query = e.target.value; });
      document.getElementById('inspSqlParams')?.addEventListener('change', (e) => {
        try { node.params = JSON.parse(e.target.value || '[]'); } catch { toast('JSON inválido em params.', 'error'); }
      });
      document.getElementById('inspSqlAssertions')?.addEventListener('change', (e) => {
        try { node.assertions = JSON.parse(e.target.value || '[]'); } catch { toast('JSON inválido em assertions.', 'error'); }
      });
    }

    function describeNodeMeta(node) {
      if (node.type === 'request') return node.requestId || '(sem request)';
      if (node.type === 'condition') return `${node.source || '?'} ${node.operator || '=='} ${node.target ?? ''}`;
      if (node.type === 'foreach') return `${node.itemsExpr || '?'} → ${node.itemVar || 'currentItem'}`;
      if (node.type === 'delay') return `${node.ms ?? 0} ms`;
      if (node.type === 'sql_assert') return node.query || '(sem SQL)';
      return '';
    }

    function renderNodes() {
      nodesLayer.innerHTML = '';
      for (const node of flowDoc.nodes) {
        const el = document.createElement('div');
        const st = nodeStatuses[node.id];
        el.className = 'flow-node'
          + (node.id === selectedNodeId ? ' is-selected' : '')
          + (st ? ` is-${st}` : '');
        el.dataset.nodeId = node.id;
        el.style.left = `${Number(node.x) || 0}px`;
        el.style.top = `${Number(node.y) || 0}px`;

        const outPortsHtml = getOutputPorts(node).map((port) => {
          const isPending = pendingEdge && pendingEdge.from === node.id && pendingEdge.port === port;
          return `<button type="button" class="flow-port-btn ${isPending ? 'is-pending' : ''}" data-port-out="${esc(port)}">${esc(port)} →</button>`;
        }).join(' ');

        el.innerHTML = `
          <div class="flow-node-head">
            <span class="flow-node-badge">${esc(node.type)}</span>
            <span class="s-fs-2xs s-c-secondary">${esc(node.id)}</span>
          </div>
          <div class="flow-node-title">${esc(node.label || node.id)}</div>
          <div class="flow-node-meta">${esc(describeNodeMeta(node))}</div>
          <div class="flow-node-ports">
            <button type="button" class="flow-port-btn" data-port-in="in">→ in</button>
            <div class="s-d-flex s-gap-2xs">${outPortsHtml}</div>
          </div>
        `;

        el.addEventListener('mousedown', (e) => {
          if (e.target.closest('button')) return;
          selectedNodeId = node.id;
          renderInspector();
          nodesLayer.querySelectorAll('.flow-node').forEach((nEl) => {
            nEl.classList.toggle('is-selected', nEl.dataset.nodeId === node.id);
          });

          const startX = e.clientX;
          const startY = e.clientY;
          const origX = Number(node.x) || 0;
          const origY = Number(node.y) || 0;

          function onMove(ev) {
            node.x = Math.max(0, origX + (ev.clientX - startX));
            node.y = Math.max(0, origY + (ev.clientY - startY));
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;
            renderEdges();
          }
          function onUp() {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
          }
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        });

        el.querySelector('[data-port-in]')?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (pendingEdge && pendingEdge.from !== node.id) {
            const exists = flowDoc.edges.some(
              (ed) => ed.from === pendingEdge.from && ed.port === pendingEdge.port && ed.to === node.id
            );
            if (!exists) {
              flowDoc.edges.push({ from: pendingEdge.from, port: pendingEdge.port, to: node.id });
            }
            pendingEdge = null;
            statusText.textContent = 'Conexão criada.';
            renderCanvas();
          }
        });

        el.querySelectorAll('[data-port-out]').forEach((portBtn) => {
          portBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const port = portBtn.dataset.portOut;
            pendingEdge = { from: node.id, port };
            statusText.textContent = `Conectando "${node.id}.${port}"... clique em "→ in" do bloco destino.`;
            renderNodes();
          });
        });

        nodesLayer.appendChild(el);
      }
    }

    function renderCanvas() {
      nameInput.value = flowDoc.name || '';
      renderNodes();
      renderEdges();
      renderInspector();
    }

    function addNode(type) {
      const id = nextNodeId();
      const offset = (flowDoc.nodes.length % 6) * 40;
      const base = { id, type, label: `${id} (${type})`, x: 100 + offset, y: 100 + offset };
      if (type === 'request') base.requestId = '';
      if (type === 'condition') { base.source = '@n1.status'; base.operator = '=='; base.target = '200'; }
      if (type === 'foreach') { base.itemsExpr = '@n1.json.items'; base.itemVar = 'currentItem'; base.maxIterations = 100; }
      if (type === 'delay') base.ms = 1000;
      if (type === 'sql_assert') {
        base.query = 'SELECT 1 AS ok';
        base.params = [];
        base.assertions = [{ source: 'dbResult.rows.0.ok', operator: '==', target: '1' }];
      }
      flowDoc.nodes.push(base);
      selectedNodeId = id;
      renderCanvas();
    }

    nameInput.addEventListener('input', () => { flowDoc.name = nameInput.value; });
    document.getElementById('btnFlowAddRequest').onclick = () => addNode('request');
    document.getElementById('btnFlowAddCondition').onclick = () => addNode('condition');
    document.getElementById('btnFlowAddForeach').onclick = () => addNode('foreach');
    document.getElementById('btnFlowAddDelay').onclick = () => addNode('delay');
    document.getElementById('btnFlowAddSql').onclick = () => addNode('sql_assert');

    document.getElementById('btnFlowExport').onclick = () => {
      const json = JSON.stringify(flowDoc, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(flowDoc.name || flowDoc.id || 'flow').toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}.flow.reqdock`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Fluxo exportado (.flow.reqdock).', 'success');
    };

    document.getElementById('btnFlowImport').onclick = () => importInput.click();
    importInput.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
          throw new Error('Formato .flow.reqdock inválido.');
        }
        flowDoc = parsed;
        nodeStatuses = {};
        selectedNodeId = flowDoc.nodes[0]?.id || null;
        renderCanvas();
        toast('Fluxo importado com sucesso.', 'success');
      } catch (err) {
        toast(`Erro ao importar: ${err.message}`, 'error');
      } finally {
        importInput.value = '';
      }
    });

    document.getElementById('btnFlowRun').onclick = async () => {
      const eng = engine();
      if (!eng) {
        toast('flowEngine não carregado.', 'error');
        return;
      }
      const requestsMap = collectAllRequests();
      const validation = eng.validateFlow(flowDoc, requestsMap);
      if (!validation.ok) {
        statusText.textContent = `Erro de validação: ${validation.errors[0]}`;
        toast(validation.errors[0], 'error');
        return;
      }

      nodeStatuses = {};
      renderNodes();
      statusText.textContent = 'Executando fluxo...';
      summaryText.textContent = '';

      const result = await eng.executeFlow(flowDoc, {
        runRequest: async (node, _vars, helpers) => {
          const reqItem = requestsMap.get(node.requestId);
          if (!reqItem) return { ok: false, status: 0, error: `Request ${node.requestId} não encontrada.` };
          const cloned = JSON.parse(JSON.stringify(reqItem));
          cloned.url = helpers.interpolate(cloned.url || '');
          if (Array.isArray(cloned.headers)) {
            cloned.headers = cloned.headers.map((h) => ({ ...h, key: helpers.interpolate(h.key), value: helpers.interpolate(h.value) }));
          }
          if (cloned.body?.raw) {
            cloned.body.raw = helpers.interpolate(cloned.body.raw);
          }
          return app().executeTabRequestObject(cloned);
        },
        runSql: async ({ query, params }) => {
          const profileId = app()?.getActiveProfile?.()?.id;
          return app().ipc.invoke('pm:db:query', { sql: query, params, profileId });
        },
        onNodeEvent: (ev) => {
          nodeStatuses[ev.nodeId] = ev.status;
          const el = nodesLayer.querySelector(`[data-node-id="${ev.nodeId}"]`);
          if (el) {
            el.classList.remove('is-running', 'is-passed', 'is-failed', 'is-skipped');
            el.classList.add(`is-${ev.status}`);
          }
        }
      });

      nodeStatuses = { ...result.nodeStatuses };
      renderNodes();
      statusText.textContent = result.ok ? 'Fluxo concluído com sucesso.' : `Fluxo falhou: ${result.error || 'verifique os blocos em vermelho.'}`;
      summaryText.textContent = `Passos: ${result.stepsExecuted}`;
    };

    btn.addEventListener('click', () => {
      modal.classList.remove('hidden');
      renderCanvas();
    });
    document.getElementById('btnCloseFlowCanvasModal').onclick = () => modal.classList.add('hidden');
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) modal.classList.add('hidden');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFlowCanvasUI);
  } else {
    initFlowCanvasUI();
  }
})();
