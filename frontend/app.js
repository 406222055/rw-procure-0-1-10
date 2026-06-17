const state = {
  data: null,
  selectedRequestId: null,
  statusFilter: "all",
  timelineExpanded: {},
  requestLogs: {}
};

const els = {
  stats: document.querySelector("#stats"),
  statusFilter: document.querySelector("#statusFilter"),
  requestList: document.querySelector("#requestList"),
  requestDetail: document.querySelector("#requestDetail"),
  selectedHint: document.querySelector("#selectedHint"),
  orderList: document.querySelector("#orderList"),
  eventList: document.querySelector("#eventList"),
  requestForm: document.querySelector("#requestForm"),
  departmentSelect: document.querySelector("#departmentSelect"),
  refreshBtn: document.querySelector("#refreshBtn"),
  toast: document.querySelector("#toast")
};

const statusClass = {
  quote_pending: "warning",
  pending_approval: "warning",
  approved: "blue",
  ordered: "blue",
  partially_received: "warning",
  received: "",
  exception: "danger",
  rejected: "danger"
};

function money(value) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    maximumFractionDigits: 0
  }).format(Number(value || 0));
}

function dateText(value) {
  if (!value) return "-";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => els.toast.classList.remove("show"), 2200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "请求失败");
  }
  return payload;
}

async function load() {
  state.data = await api("/api/bootstrap");
  if (!state.selectedRequestId && state.data.requests.length) {
    state.selectedRequestId = state.data.requests[0].id;
  }
  if (!state.data.requests.some((item) => item.id === state.selectedRequestId)) {
    state.selectedRequestId = state.data.requests[0]?.id || null;
  }
  render();
}

function replaceData(payload) {
  state.data = payload;
  state.requestLogs = {};
  if (!state.data.requests.some((item) => item.id === state.selectedRequestId)) {
    state.selectedRequestId = state.data.requests[0]?.id || null;
  }
  render();
}

function render() {
  renderStatusFilter();
  renderDepartments();
  renderStats();
  renderRequests();
  renderDetail();
  renderOrders();
  renderEvents();
}

async function renderDetailAsync() {
  const request = selectedRequest();
  if (!request) {
    els.selectedHint.textContent = "";
    els.requestDetail.className = "detail-empty";
    els.requestDetail.textContent = "请选择一条采购申请";
    return;
  }
  els.selectedHint.textContent = request.requestNo;
  els.requestDetail.className = "detail-body";
  const timelineHtml = await renderTimeline(request);
  els.requestDetail.innerHTML = `
    <div class="summary-grid">
      <div class="summary-item"><span>申请人</span><strong>${request.requester}</strong></div>
      <div class="summary-item"><span>数量</span><strong>${request.quantity}</strong></div>
      <div class="summary-item"><span>预算</span><strong>${money(request.budget)}</strong></div>
      <div class="summary-item"><span>品类</span><strong>${request.category}</strong></div>
      <div class="summary-item"><span>需用日期</span><strong>${request.neededDate}</strong></div>
      <div class="summary-item"><span>状态</span><strong>${request.statusLabel}</strong></div>
    </div>
    <p>${request.reason}</p>
    ${renderQuotes(request)}
    ${renderQuoteForm(request)}
    ${renderApprovals(request)}
    ${timelineHtml}
  `;
}

function renderDetail() {
  const request = selectedRequest();
  if (!request) {
    els.selectedHint.textContent = "";
    els.requestDetail.className = "detail-empty";
    els.requestDetail.textContent = "请选择一条采购申请";
    return;
  }
  els.selectedHint.textContent = request.requestNo;
  els.requestDetail.className = "detail-body";
  els.requestDetail.innerHTML = `
    <div class="summary-grid">
      <div class="summary-item"><span>申请人</span><strong>${request.requester}</strong></div>
      <div class="summary-item"><span>数量</span><strong>${request.quantity}</strong></div>
      <div class="summary-item"><span>预算</span><strong>${money(request.budget)}</strong></div>
      <div class="summary-item"><span>品类</span><strong>${request.category}</strong></div>
      <div class="summary-item"><span>需用日期</span><strong>${request.neededDate}</strong></div>
      <div class="summary-item"><span>状态</span><strong>${request.statusLabel}</strong></div>
    </div>
    <p>${request.reason}</p>
    ${renderQuotes(request)}
    ${renderQuoteForm(request)}
    ${renderApprovals(request)}
    <div class="section-title"><h3>操作日志</h3><span class="muted">加载中...</span></div>
    <div class="timeline-loading"><div class="empty">正在加载操作日志...</div></div>
  `;
  renderDetailAsync();
}

function renderStatusFilter() {
  const current = els.statusFilter.value || state.statusFilter;
  const entries = Object.entries(state.data.statusLabels);
  els.statusFilter.innerHTML = `<option value="all">全部状态</option>${entries
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join("")}`;
  els.statusFilter.value = current;
}

function renderDepartments() {
  els.departmentSelect.innerHTML = state.data.departments.map((item) => `<option value="${item}">${item}</option>`).join("");
}

function renderStats() {
  const stats = state.data.stats;
  els.stats.innerHTML = [
    ["申请总数", stats.totalRequests],
    ["待审批", stats.pendingApproval],
    ["待收货采购单", stats.pendingReceive],
    ["未关闭异常", stats.exceptionCount],
    ["已下单金额", money(stats.orderedAmount)]
  ]
    .map(([label, value]) => `<div class="stat"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
}

function filteredRequests() {
  if (state.statusFilter === "all") return state.data.requests;
  return state.data.requests.filter((request) => request.status === state.statusFilter);
}

function renderRequests() {
  const requests = filteredRequests();
  if (!requests.length) {
    els.requestList.innerHTML = `<div class="empty">没有符合条件的采购申请</div>`;
    return;
  }
  els.requestList.innerHTML = requests
    .map((request) => {
      const selected = request.id === state.selectedRequestId ? " active" : "";
      return `
        <article class="request-card${selected}" data-request-id="${request.id}">
          <h3>${request.itemName}</h3>
          <div class="request-meta">
            <span class="badge ${statusClass[request.status] || ""}">${request.statusLabel}</span>
            <span>${request.requestNo}</span>
            <span>${request.department}</span>
            <span>预算 ${money(request.budget)}</span>
            <span>需用 ${request.neededDate}</span>
          </div>
        </article>
      `;
    })
    .join("");
}

function selectedRequest() {
  return state.data.requests.find((request) => request.id === state.selectedRequestId);
}

function renderQuotes(request) {
  const quoteCards = request.quotes.length
    ? request.quotes
        .map((quote) => {
          const isSelected = quote.id === request.selectedQuoteId;
          return `
            <article class="quote-card ${isSelected ? "selected" : ""}">
              <div class="quote-head">
                <div>
                  <h4>${quote.supplier?.name || "未知供应商"}</h4>
                  <div class="quote-meta">
                    <span>单价 ${money(quote.unitPrice)}</span>
                    <span>合计 ${money(quote.totalAmount)}</span>
                    <span>${quote.leadDays} 天交付</span>
                    <span>${quote.warranty}</span>
                  </div>
                </div>
                <span class="badge ${isSelected ? "" : "blue"}">${isSelected ? "已选定" : `评分 ${quote.supplier?.rating || "-"}`}</span>
              </div>
              <div class="quote-actions">
                <button class="secondary" data-action="selectQuote" data-quote-id="${quote.id}" ${request.orderId ? "disabled" : ""}>选定报价</button>
              </div>
            </article>
          `;
        })
        .join("")
    : `<div class="empty">还没有供应商报价</div>`;
  return `
    <div class="section-title"><h3>供应商报价</h3></div>
    <div class="quote-list">${quoteCards}</div>
  `;
}

function renderQuoteForm(request) {
  const canQuote = ["quote_pending", "pending_approval", "rejected"].includes(request.status);
  if (!canQuote) return "";
  return `
    <form class="inline-form" data-form="quote">
      <label>
        <span>供应商</span>
        <select name="supplierId" required>
          ${state.data.suppliers.map((supplier) => `<option value="${supplier.id}">${supplier.name}</option>`).join("")}
        </select>
      </label>
      <label>
        <span>单价</span>
        <input name="unitPrice" type="number" min="1" required />
      </label>
      <label>
        <span>交付天数</span>
        <input name="leadDays" type="number" min="1" required />
      </label>
      <label>
        <span>质保</span>
        <input name="warranty" required placeholder="如 一年质保" />
      </label>
      <label class="full">
        <span>备注</span>
        <textarea name="note" rows="2"></textarea>
      </label>
      <button class="full" type="submit">追加报价</button>
    </form>
  `;
}

function renderApprovals(request) {
  const approvals = request.approvals.length
    ? request.approvals
        .map(
          (approval) => `
          <div class="approval-card">
            <strong>${approval.role}：${approval.decision === "approved" ? "通过" : "驳回"}</strong>
            <div class="quote-meta">
              <span>${approval.approver}</span>
              <span>${dateText(approval.createdAt)}</span>
              <span>${approval.note || "无备注"}</span>
            </div>
          </div>
        `
        )
        .join("")
    : `<div class="empty">还没有审批记录</div>`;
  const canApprove = request.status === "pending_approval";
  return `
    <div class="section-title"><h3>审批记录</h3></div>
    <div class="approval-list">${approvals}</div>
    ${
      canApprove
        ? `
      <form class="inline-form" data-form="approval">
        <label>
          <span>审批角色</span>
          <select name="role">
            <option value="部门负责人">部门负责人</option>
            <option value="财务审核">财务审核</option>
          </select>
        </label>
        <label>
          <span>审批人</span>
          <input name="approver" required placeholder="姓名" />
        </label>
        <label>
          <span>意见</span>
          <select name="decision">
            <option value="approved">通过</option>
            <option value="rejected">驳回</option>
          </select>
        </label>
        <label>
          <span>备注</span>
          <input name="note" placeholder="可选" />
        </label>
        <button class="full" type="submit">提交审批</button>
      </form>
    `
        : ""
    }
  `;
}

function renderOrders() {
  if (!state.data.orders.length) {
    els.orderList.innerHTML = `<div class="empty">还没有采购单</div>`;
    return;
  }
  els.orderList.innerHTML = state.data.orders
    .map((order) => {
      const percent = Math.round((order.receivedQuantity / order.quantity) * 100);
      const canReceive = ["ordered", "partially_received"].includes(order.status);
      return `
        <article class="order-card" data-order-id="${order.id}">
          <div class="order-head">
            <div>
              <h3>${order.orderNo}</h3>
              <div class="order-meta">
                <span>${order.request?.itemName || "-"}</span>
                <span>${order.supplier?.name || "-"}</span>
                <span>${money(order.totalAmount)}</span>
              </div>
            </div>
            <span class="badge ${statusClass[order.status] || ""}">${state.data.statusLabels[order.status] || order.status}</span>
          </div>
          <div class="progress"><span style="width:${percent}%"></span></div>
          <div class="order-meta"><span>已收 ${order.receivedQuantity}/${order.quantity}</span><span>更新时间 ${dateText(order.updatedAt)}</span></div>
          ${
            canReceive
              ? `
              <form class="inline-form" data-form="receive">
                <label><span>收货数量</span><input name="quantity" type="number" min="1" max="${order.quantity - order.receivedQuantity}" required /></label>
                <label><span>验收人</span><input name="inspector" required /></label>
                <label class="full"><span>备注</span><input name="note" /></label>
                <button class="full" type="submit">登记收货</button>
              </form>
            `
              : ""
          }
          <form class="inline-form" data-form="exception">
            <label><span>异常类型</span><input name="type" required placeholder="如 少发、破损、延期" /></label>
            <label><span>负责人</span><input name="owner" required /></label>
            <label class="full"><span>异常说明</span><textarea name="description" rows="2" required></textarea></label>
            <button class="full warning" type="submit">登记异常</button>
          </form>
        </article>
      `;
    })
    .join("");
}

function renderEvents() {
  els.eventList.innerHTML = state.data.events
    .map(
      (event) => `
      <div class="event-item">
        ${event.message}
        <time>${dateText(event.createdAt)}</time>
      </div>
    `
    )
    .join("");
}

const ACTION_LABELS = {
  create_request: "提交申请",
  add_quote: "提交报价",
  select_quote: "选定报价",
  approve_pass: "审批通过",
  approve_reject: "审批驳回",
  create_order: "生成采购单",
  order_created: "采购单生成",
  receive_goods: "收货登记",
  order_received: "采购单收货",
  register_exception: "异常登记",
  order_exception: "采购单异常"
};

function actionLabel(actionType) {
  return ACTION_LABELS[actionType] || actionType || "操作";
}

function statusBadge(status) {
  if (!status) return "-";
  const label = state.data.statusLabels[status] || status;
  const cls = statusClass[status] || "";
  return `<span class="badge ${cls}">${label}</span>`;
}

function renderTimelineDetails(log) {
  const parts = [];
  const details = log.details || {};

  if (log.actionType === "approve_pass" || log.actionType === "approve_reject") {
    if (details.role) parts.push(`<span>角色：${details.role}</span>`);
    if (details.note) parts.push(`<span class="timeline-note">审批意见：${details.note}</span>`);
  } else if (log.actionType === "receive_goods" || log.actionType === "order_received") {
    if (details.receivedQuantity !== undefined) {
      parts.push(`<span>收货数量：${details.receivedQuantity} 件</span>`);
    }
    if (details.totalReceived !== undefined && details.totalQuantity !== undefined) {
      parts.push(`<span>累计：${details.totalReceived}/${details.totalQuantity}</span>`);
    }
    if (details.note) parts.push(`<span class="timeline-note">备注：${details.note}</span>`);
  } else if (log.actionType === "register_exception" || log.actionType === "order_exception") {
    if (details.exceptionType) parts.push(`<span>异常类型：${details.exceptionType}</span>`);
    if (details.description) parts.push(`<span class="timeline-note">异常说明：${details.description}</span>`);
    if (details.owner) parts.push(`<span>负责人：${details.owner}</span>`);
  } else if (log.actionType === "add_quote") {
    if (details.supplierName) parts.push(`<span>供应商：${details.supplierName}</span>`);
    if (details.unitPrice !== undefined) parts.push(`<span>单价：${money(details.unitPrice)}</span>`);
    if (details.leadDays !== undefined) parts.push(`<span>交付：${details.leadDays} 天</span>`);
  } else if (log.actionType === "select_quote") {
    if (details.supplierName) parts.push(`<span>选定供应商：${details.supplierName}</span>`);
    if (details.unitPrice !== undefined) parts.push(`<span>单价：${money(details.unitPrice)}</span>`);
  } else if (log.actionType === "create_order" || log.actionType === "order_created") {
    if (details.orderNo) parts.push(`<span>采购单号：${details.orderNo}</span>`);
    if (details.quantity !== undefined) parts.push(`<span>数量：${details.quantity}</span>`);
    if (details.totalAmount !== undefined) parts.push(`<span>金额：${money(details.totalAmount)}</span>`);
  } else if (log.actionType === "create_request") {
    if (details.itemName) parts.push(`<span>物品：${details.itemName}</span>`);
    if (details.quantity !== undefined) parts.push(`<span>数量：${details.quantity}</span>`);
    if (details.budget !== undefined) parts.push(`<span>预算：${money(details.budget)}</span>`);
  }

  return parts.length ? `<div class="timeline-details">${parts.join("")}</div>` : "";
}

function renderTimelineItem(log, index, total) {
  const showStatus = log.fromStatus || log.toStatus;
  const isLast = index === total - 1;
  return `
    <div class="timeline-item ${isLast ? "last" : ""}">
      <div class="timeline-dot"></div>
      <div class="timeline-content">
        <div class="timeline-head">
          <span class="timeline-action">${actionLabel(log.actionType)}</span>
          ${log.operator ? `<span class="timeline-operator">操作人：${log.operator}</span>` : ""}
          <time class="timeline-time">${dateText(log.createdAt)}</time>
        </div>
        <div class="timeline-message">${log.message}</div>
        ${showStatus ? `
          <div class="timeline-status">
            ${log.fromStatus ? `<span class="status-label">变更前</span>${statusBadge(log.fromStatus)}` : ""}
            ${log.fromStatus && log.toStatus ? `<span class="status-arrow">→</span>` : ""}
            ${log.toStatus ? `<span class="status-label">变更后</span>${statusBadge(log.toStatus)}` : ""}
          </div>
        ` : ""}
        ${renderTimelineDetails(log)}
      </div>
    </div>
  `;
}

async function loadRequestLogs(requestId) {
  try {
    const result = await api(`/api/requests/${requestId}/logs`);
    state.requestLogs[requestId] = result.logs;
    return result.logs;
  } catch (e) {
    return [];
  }
}

async function renderTimeline(request) {
  const requestId = request.id;
  let logs = state.requestLogs[requestId];
  if (!logs) {
    logs = await loadRequestLogs(requestId);
  }
  if (!logs || !logs.length) {
    return `
      <div class="section-title"><h3>操作日志</h3></div>
      <div class="empty">暂无操作记录</div>
    `;
  }
  const expanded = !!state.timelineExpanded[requestId];
  const DEFAULT_COUNT = 10;
  const total = logs.length;
  const displayLogs = expanded ? logs : logs.slice(0, DEFAULT_COUNT);
  const timelineHtml = displayLogs
    .map((log, idx) => renderTimelineItem(log, idx, displayLogs.length))
    .join("");
  const toggleBtn = total > DEFAULT_COUNT
    ? `<button class="secondary timeline-toggle" data-request-id="${requestId}" data-action="toggleTimeline">
        ${expanded ? `收起（共 ${total} 条）` : `展开全部（${DEFAULT_COUNT}/${total}）`}
      </button>`
    : "";
  return `
    <div class="section-title"><h3>操作日志</h3><span class="muted">共 ${total} 条记录</span></div>
    <div class="timeline">${timelineHtml}</div>
    ${toggleBtn}
  `;
}

function formPayload(form) {
  const formData = new FormData(form);
  return Object.fromEntries(formData.entries());
}

els.requestList.addEventListener("click", (event) => {
  const card = event.target.closest("[data-request-id]");
  if (!card) return;
  state.selectedRequestId = card.dataset.requestId;
  render();
});

els.statusFilter.addEventListener("change", (event) => {
  state.statusFilter = event.target.value;
  renderRequests();
});

els.refreshBtn.addEventListener("click", async () => {
  await load();
  toast("数据已刷新");
});

els.requestForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const payload = formPayload(event.currentTarget);
    const data = await api("/api/requests", { method: "POST", body: JSON.stringify(payload) });
    event.currentTarget.reset();
    replaceData(data);
    toast("采购申请已提交");
  } catch (error) {
    toast(error.message);
  }
});

els.requestDetail.addEventListener("click", async (event) => {
  const selectButton = event.target.closest("[data-action='selectQuote']");
  if (selectButton) {
    const request = selectedRequest();
    try {
      const data = await api(`/api/requests/${request.id}/select-quote`, {
        method: "POST",
        body: JSON.stringify({ quoteId: selectButton.dataset.quoteId })
      });
      replaceData(data);
      toast("已选定报价");
    } catch (error) {
      toast(error.message);
    }
    return;
  }
  const toggleBtn = event.target.closest("[data-action='toggleTimeline']");
  if (toggleBtn) {
    const requestId = toggleBtn.dataset.requestId;
    state.timelineExpanded[requestId] = !state.timelineExpanded[requestId];
    renderDetailAsync();
    return;
  }
});

els.requestDetail.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const request = selectedRequest();
  try {
    const payload = formPayload(form);
    const endpoint =
      form.dataset.form === "quote" ? `/api/requests/${request.id}/quotes` : `/api/requests/${request.id}/approve`;
    const data = await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
    replaceData(data);
    toast(form.dataset.form === "quote" ? "报价已保存" : "审批已提交");
  } catch (error) {
    toast(error.message);
  }
});

els.orderList.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const card = form.closest("[data-order-id]");
  const orderId = card.dataset.orderId;
  const endpoint = form.dataset.form === "receive" ? `/api/orders/${orderId}/receive` : `/api/orders/${orderId}/exception`;
  try {
    const data = await api(endpoint, { method: "POST", body: JSON.stringify(formPayload(form)) });
    replaceData(data);
    toast(form.dataset.form === "receive" ? "收货已登记" : "异常已登记");
  } catch (error) {
    toast(error.message);
  }
});

load().catch((error) => toast(error.message));
