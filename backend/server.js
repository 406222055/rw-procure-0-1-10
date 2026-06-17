const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 5192);
const ROOT = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(ROOT, "frontend");
const DATA_FILE = path.join(__dirname, "data.json");

const STATUS_LABELS = {
  quote_pending: "待报价",
  pending_approval: "待审批",
  approved: "已审批",
  ordered: "已下单",
  partially_received: "部分收货",
  received: "已收货",
  exception: "有异常",
  rejected: "已驳回"
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

function readStore() {
  return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}

function writeStore(store) {
  fs.writeFileSync(DATA_FILE, `${JSON.stringify(store, null, 2)}\n`, "utf8");
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function sendError(res, statusCode, message, details) {
  sendJson(res, statusCode, { error: message, details });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("请求内容过大"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error("请求体不是有效 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function nextId(store, key, prefix) {
  store.counters[key] = (store.counters[key] || 0) + 1;
  return `${prefix}-${String(store.counters[key]).padStart(3, "0")}`;
}

function todayStamp() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function addEvent(store, targetType, targetId, message, extra = {}) {
  store.events.unshift({
    id: nextId(store, "event", "evt"),
    targetType,
    targetId,
    message,
    operator: extra.operator || null,
    fromStatus: extra.fromStatus || null,
    toStatus: extra.toStatus || null,
    actionType: extra.actionType || null,
    details: extra.details || null,
    createdAt: new Date().toISOString()
  });
  store.events = store.events.slice(0, 200);
}

function requireFields(payload, fields) {
  const missing = fields.filter((field) => payload[field] === undefined || payload[field] === null || payload[field] === "");
  if (missing.length) {
    return `缺少字段：${missing.join("、")}`;
  }
  return "";
}

function findRequest(store, requestId) {
  return store.requests.find((request) => request.id === requestId);
}

function findOrder(store, orderId) {
  return store.orders.find((order) => order.id === orderId);
}

function supplierById(store, supplierId) {
  return store.suppliers.find((supplier) => supplier.id === supplierId);
}

function quoteTotal(request, quote) {
  return Number(request.quantity) * Number(quote.unitPrice);
}

function decorateRequest(store, request) {
  const quotes = store.quotes
    .filter((quote) => quote.requestId === request.id)
    .map((quote) => ({
      ...quote,
      supplier: supplierById(store, quote.supplierId),
      totalAmount: quoteTotal(request, quote)
    }));
  const selectedQuote = quotes.find((quote) => quote.id === request.selectedQuoteId) || null;
  const approvals = store.approvals.filter((approval) => approval.requestId === request.id);
  const order = request.orderId ? store.orders.find((item) => item.id === request.orderId) : null;
  return {
    ...request,
    statusLabel: STATUS_LABELS[request.status] || request.status,
    quotes,
    selectedQuote,
    approvals,
    order
  };
}

function decorateOrder(store, order) {
  const request = findRequest(store, order.requestId);
  const supplier = supplierById(store, order.supplierId);
  return {
    ...order,
    request,
    supplier,
    receipts: store.receipts.filter((receipt) => receipt.orderId === order.id),
    exceptions: store.exceptions.filter((item) => item.orderId === order.id)
  };
}

function decorateEvent(event, store) {
  const decorated = {
    id: event.id,
    targetType: event.targetType,
    targetId: event.targetId,
    message: event.message,
    operator: event.operator || null,
    fromStatus: event.fromStatus || null,
    toStatus: event.toStatus || null,
    actionType: event.actionType || null,
    details: event.details || null,
    createdAt: event.createdAt
  };
  if (!decorated.actionType && !decorated.operator && !decorated.fromStatus && !decorated.details) {
    const msg = event.message || "";
    if (msg.includes("提交采购申请")) {
      decorated.actionType = "create_request";
      const operatorMatch = msg.match(/^(.+?)提交采购申请/);
      if (operatorMatch) decorated.operator = operatorMatch[1].trim();
      decorated.toStatus = "quote_pending";
      if (store) {
        const request = findRequest(store, event.targetId);
        if (request) {
          decorated.details = {
            itemName: request.itemName,
            quantity: request.quantity,
            budget: request.budget
          };
        }
      }
    } else if (msg.includes("提交报价")) {
      decorated.actionType = "add_quote";
      const supplierMatch = msg.match(/^(.+?)为/);
      if (supplierMatch) decorated.operator = supplierMatch[1].trim();
      if (store) {
        const quote = store.quotes.find((q) => q.requestId === event.targetId && Math.abs(new Date(q.createdAt) - new Date(event.createdAt)) < 1000);
        if (quote) {
          const supplier = supplierById(store, quote.supplierId);
          decorated.details = {
            supplierId: quote.supplierId,
            supplierName: supplier?.name,
            unitPrice: quote.unitPrice,
            leadDays: quote.leadDays
          };
          decorated.operator = supplier?.name || decorated.operator;
        }
      }
    } else if (msg.includes("选定") && msg.includes("报价")) {
      decorated.actionType = "select_quote";
      decorated.toStatus = "pending_approval";
      if (store) {
        const request = findRequest(store, event.targetId);
        if (request && request.selectedQuoteId) {
          const quote = store.quotes.find((q) => q.id === request.selectedQuoteId);
          if (quote) {
            const supplier = supplierById(store, quote.supplierId);
            decorated.fromStatus = request.status === "pending_approval" ? "quote_pending" : request.status;
            decorated.details = {
              supplierId: quote.supplierId,
              supplierName: supplier?.name,
              quoteId: quote.id,
              unitPrice: quote.unitPrice
            };
          }
        }
      }
    } else if (msg.includes("通过")) {
      decorated.actionType = "approve_pass";
      const roleMatch = msg.match(/^(.+?)通过/);
      if (roleMatch) {
        const role = roleMatch[1].trim();
        decorated.operator = role;
        if (store) {
          const approval = store.approvals.find((a) => a.requestId === event.targetId && a.role === role && a.decision === "approved");
          if (approval) {
            decorated.operator = approval.approver;
            decorated.details = {
              role: approval.role,
              decision: "approved",
              note: approval.note
            };
            const request = findRequest(store, event.targetId);
            decorated.fromStatus = request ? request.status : "pending_approval";
            decorated.toStatus = request ? request.status : "pending_approval";
          }
        }
      }
    } else if (msg.includes("驳回")) {
      decorated.actionType = "approve_reject";
      decorated.toStatus = "rejected";
      const roleMatch = msg.match(/^(.+?)驳回/);
      if (roleMatch) {
        const role = roleMatch[1].trim();
        decorated.operator = role;
        if (store) {
          const approval = store.approvals.find((a) => a.requestId === event.targetId && a.role === role && a.decision === "rejected");
          if (approval) {
            decorated.operator = approval.approver;
            decorated.details = {
              role: approval.role,
              decision: "rejected",
              note: approval.note
            };
            decorated.fromStatus = "pending_approval";
          }
        }
      }
    } else if (msg.includes("已生成") || msg.includes("生成采购单")) {
      decorated.actionType = "create_order";
      decorated.toStatus = "ordered";
      if (store) {
        const order = findOrder(store, event.targetId);
        if (order) {
          decorated.details = {
            orderNo: order.orderNo,
            quantity: order.quantity,
            totalAmount: order.totalAmount
          };
        }
      }
    } else if (msg.includes("关联采购单收货")) {
      decorated.actionType = "order_received";
      if (store) {
        const request = findRequest(store, event.targetId);
        if (request) {
          const order = request.orderId ? findOrder(store, request.orderId) : null;
          if (order) {
            const receipt = store.receipts
              .filter((r) => r.orderId === order.id)
              .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
            if (receipt) {
              decorated.operator = receipt.inspector;
              decorated.fromStatus = order.status;
              decorated.toStatus = order.status;
              decorated.details = {
                orderId: order.id,
                orderNo: order.orderNo,
                receivedQuantity: receipt.quantity,
                totalReceived: order.receivedQuantity,
                totalQuantity: order.quantity,
                note: receipt.note
              };
            }
          }
        }
      }
    } else if (msg.includes("收货")) {
      decorated.actionType = "receive_goods";
      const qtyMatch = msg.match(/收货\s*(\d+)\s*件/);
      if (qtyMatch) {
        const qty = Number(qtyMatch[1]);
        decorated.details = decorated.details || {};
        decorated.details.receivedQuantity = qty;
      }
      if (store) {
        const order = findOrder(store, event.targetId);
        if (order) {
          const receipt = store.receipts
            .filter((r) => r.orderId === order.id)
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
          if (receipt) {
            decorated.operator = receipt.inspector;
            decorated.fromStatus = order.receivedQuantity === order.quantity
              ? (order.receivedQuantity - receipt.quantity === 0 ? "ordered" : "partially_received")
              : "ordered";
            decorated.toStatus = order.status;
            decorated.details = {
              receivedQuantity: receipt.quantity,
              totalReceived: order.receivedQuantity,
              totalQuantity: order.quantity,
              note: receipt.note
            };
          }
        }
      }
    } else if (msg.includes("关联采购单登记异常")) {
      decorated.actionType = "order_exception";
      decorated.toStatus = "exception";
      if (store) {
        const request = findRequest(store, event.targetId);
        if (request) {
          const order = request.orderId ? findOrder(store, request.orderId) : null;
          if (order) {
            const exception = store.exceptions
              .filter((e) => e.orderId === order.id)
              .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
            if (exception) {
              decorated.operator = exception.owner;
              decorated.fromStatus = order.status;
              decorated.toStatus = "exception";
              decorated.details = {
                orderId: order.id,
                orderNo: order.orderNo,
                exceptionType: exception.type,
                description: exception.description,
                owner: exception.owner
              };
            }
          }
        }
      }
    } else if (msg.includes("异常")) {
      decorated.actionType = "register_exception";
      decorated.toStatus = "exception";
      const typeMatch = msg.match(/异常[：:]\s*(.+)$/);
      if (typeMatch) {
        decorated.details = decorated.details || {};
        decorated.details.exceptionType = typeMatch[1].trim();
      }
      if (store) {
        const order = findOrder(store, event.targetId);
        if (order) {
          const exception = store.exceptions
            .filter((e) => e.orderId === order.id)
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
          if (exception) {
            decorated.operator = exception.owner;
            decorated.fromStatus = order.status;
            decorated.toStatus = "exception";
            decorated.details = {
              exceptionType: exception.type,
              description: exception.description,
              owner: exception.owner
            };
          }
        }
      }
    }
  }
  return decorated;
}

function estimateSelectQuoteAt(request, store) {
  if (request.selectedAt) return request.selectedAt;
  const approvals = store.approvals
    .filter((a) => a.requestId === request.id)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  if (approvals.length > 0) {
    const firstApproval = approvals[0];
    const t = new Date(firstApproval.createdAt).getTime() - 60 * 1000;
    return new Date(t).toISOString();
  }
  const quotes = store.quotes
    .filter((q) => q.requestId === request.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (quotes.length > 0) {
    const lastQuote = quotes[0];
    const t = new Date(lastQuote.createdAt).getTime() + 60 * 1000;
    return new Date(t).toISOString();
  }
  return request.updatedAt;
}

function isLastApproval(approval, request, store) {
  const quote = store.quotes.find((q) => q.id === request.selectedQuoteId);
  const total = quote ? quoteTotal(request, quote) : request.budget;
  const needsFinance = total >= 5000;
  if (approval.role === "财务审核") return true;
  if (approval.role === "部门负责人" && !needsFinance) return true;
  return false;
}

function buildLogFromApproval(approval, request, store) {
  const decisionText = approval.decision === "approved" ? "通过" : "驳回";
  const isLast = approval.decision === "approved" && isLastApproval(approval, request, store);
  let toStatus;
  if (approval.decision === "rejected") {
    toStatus = "rejected";
  } else if (isLast) {
    toStatus = "approved";
  } else {
    toStatus = "pending_approval";
  }
  return {
    id: `log-approval-${approval.id}`,
    targetType: "request",
    targetId: approval.requestId,
    message: `${approval.role} ${decisionText} ${request.requestNo}`,
    operator: approval.approver,
    fromStatus: "pending_approval",
    toStatus,
    actionType: approval.decision === "approved" ? "approve_pass" : "approve_reject",
    details: {
      role: approval.role,
      decision: approval.decision,
      note: approval.note,
      isLastApproval: isLast
    },
    createdAt: approval.createdAt
  };
}

function buildLogFromReceipt(receipt, order, request, cumulativeBefore) {
  const cumulativeAfter = cumulativeBefore + receipt.quantity;
  const fromStatus = cumulativeBefore === 0 ? "ordered" : "partially_received";
  const toStatus = cumulativeAfter === order.quantity ? "received" : "partially_received";
  return {
    id: `log-receipt-${receipt.id}`,
    targetType: "request",
    targetId: request.id,
    message: `${order.orderNo} 收货 ${receipt.quantity} 件`,
    operator: receipt.inspector,
    fromStatus,
    toStatus,
    actionType: "receive_goods",
    details: {
      orderId: order.id,
      orderNo: order.orderNo,
      receivedQuantity: receipt.quantity,
      totalReceived: cumulativeAfter,
      totalQuantity: order.quantity,
      note: receipt.note
    },
    createdAt: receipt.createdAt
  };
}

function buildLogFromException(exception, order, request, statusBefore) {
  return {
    id: `log-exception-${exception.id}`,
    targetType: "request",
    targetId: request.id,
    message: `${order.orderNo} 登记异常：${exception.type}`,
    operator: exception.owner,
    fromStatus: statusBefore,
    toStatus: "exception",
    actionType: "register_exception",
    details: {
      orderId: order.id,
      orderNo: order.orderNo,
      exceptionType: exception.type,
      description: exception.description,
      owner: exception.owner
    },
    createdAt: exception.createdAt
  };
}

function buildLogFromQuote(quote, request, store) {
  const supplier = supplierById(store, quote.supplierId);
  return {
    id: `log-quote-${quote.id}`,
    targetType: "request",
    targetId: request.id,
    message: `${supplier?.name || "供应商"} 为 ${request.requestNo} 提交报价`,
    operator: supplier?.name || null,
    fromStatus: "quote_pending",
    toStatus: "quote_pending",
    actionType: "add_quote",
    details: {
      supplierId: quote.supplierId,
      supplierName: supplier?.name,
      unitPrice: quote.unitPrice,
      leadDays: quote.leadDays
    },
    createdAt: quote.createdAt
  };
}

function buildLogFromRequestCreate(request) {
  return {
    id: `log-request-${request.id}`,
    targetType: "request",
    targetId: request.id,
    message: `${request.requester} 提交采购申请 ${request.requestNo}`,
    operator: request.requester,
    fromStatus: null,
    toStatus: "quote_pending",
    actionType: "create_request",
    details: {
      itemName: request.itemName,
      quantity: request.quantity,
      budget: request.budget
    },
    createdAt: request.createdAt
  };
}

function buildLogFromOrderCreate(order, request) {
  return {
    id: `log-order-${order.id}`,
    targetType: "request",
    targetId: request.id,
    message: `采购申请 ${request.requestNo} 已生成采购单 ${order.orderNo}`,
    operator: null,
    fromStatus: "approved",
    toStatus: "ordered",
    actionType: "order_created",
    details: {
      orderId: order.id,
      orderNo: order.orderNo,
      quantity: order.quantity,
      totalAmount: order.totalAmount
    },
    createdAt: order.createdAt
  };
}

function buildLogFromSelectQuote(request, store) {
  const quote = store.quotes.find((q) => q.id === request.selectedQuoteId);
  if (!quote) return null;
  const supplier = supplierById(store, quote.supplierId);
  return {
    id: `log-select-quote-${request.id}`,
    targetType: "request",
    targetId: request.id,
    message: `${request.requestNo} 选定 ${supplier?.name || "供应商"} 报价，进入审批`,
    operator: null,
    fromStatus: "quote_pending",
    toStatus: "pending_approval",
    actionType: "select_quote",
    details: {
      supplierId: quote.supplierId,
      supplierName: supplier?.name,
      quoteId: quote.id,
      unitPrice: quote.unitPrice
    },
    createdAt: estimateSelectQuoteAt(request, store)
  };
}

function normalizeActionType(actionType, targetType) {
  const map = {
    create_order: "order_created",
    order_received: "receive_goods",
    order_exception: "register_exception"
  };
  return map[actionType] || actionType;
}

function buildRequestLogs(store, requestId) {
  const request = findRequest(store, requestId);
  if (!request) return [];

  const allLogs = [];
  const seenKeys = new Set();

  function addLog(log) {
    if (!log) return;
    const normType = normalizeActionType(log.actionType, log.targetType);
    const key = `${normType}-${new Date(log.createdAt).getTime()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    allLogs.push(log);
  }

  addLog(buildLogFromRequestCreate(request));

  store.quotes
    .filter((q) => q.requestId === requestId)
    .forEach((quote) => addLog(buildLogFromQuote(quote, request, store)));

  if (request.selectedQuoteId) {
    addLog(buildLogFromSelectQuote(request, store));
  }

  store.approvals
    .filter((a) => a.requestId === requestId)
    .forEach((approval) => addLog(buildLogFromApproval(approval, request, store)));

  const orders = store.orders.filter((o) => o.requestId === requestId);
  orders.forEach((order) => {
    addLog(buildLogFromOrderCreate(order, request));

    const receipts = store.receipts
      .filter((r) => r.orderId === order.id)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    let cumulativeQty = 0;
    receipts.forEach((receipt) => {
      addLog(buildLogFromReceipt(receipt, order, request, cumulativeQty));
      cumulativeQty += receipt.quantity;
    });

    const exceptions = store.exceptions
      .filter((e) => e.orderId === order.id)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    exceptions.forEach((exception) => {
      let statusBefore = "ordered";
      const totalReceivedBefore = receipts
        .filter((r) => new Date(r.createdAt) < new Date(exception.createdAt))
        .reduce((sum, r) => sum + r.quantity, 0);
      if (totalReceivedBefore > 0 && totalReceivedBefore < order.quantity) {
        statusBefore = "partially_received";
      } else if (totalReceivedBefore === order.quantity) {
        statusBefore = "received";
      }
      const priorException = exceptions.some(
        (e) => new Date(e.createdAt) < new Date(exception.createdAt)
      );
      if (priorException) statusBefore = "exception";
      addLog(buildLogFromException(exception, order, request, statusBefore));
    });
  });

  const orderIds = orders.map((o) => o.id);
  const businessActionTypes = new Set([
    'create_request',
    'add_quote',
    'select_quote',
    'approve_pass',
    'approve_reject',
    'order_created',
    'receive_goods',
    'register_exception'
  ]);
  store.events
    .filter((event) => {
      if (event.targetType === "request" && event.targetId === requestId) return true;
      if (event.targetType === "order" && orderIds.includes(event.targetId)) return true;
      return false;
    })
    .forEach((event) => {
      const decorated = decorateEvent(event, store);
      const normType = normalizeActionType(decorated.actionType, decorated.targetType);
      if (businessActionTypes.has(normType)) return;
      const key = `${normType}-${new Date(decorated.createdAt).getTime()}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        allLogs.push(decorated);
      }
    });

  allLogs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return allLogs;
}

function buildStats(store) {
  const amountByStatus = store.requests.reduce((acc, request) => {
    const selected = store.quotes.find((quote) => quote.id === request.selectedQuoteId);
    const amount = selected ? quoteTotal(request, selected) : 0;
    acc[request.status] = (acc[request.status] || 0) + amount;
    return acc;
  }, {});
  const pendingApproval = store.requests.filter((request) => request.status === "pending_approval").length;
  const pendingReceive = store.orders.filter((order) => ["ordered", "partially_received"].includes(order.status)).length;
  const exceptionCount = store.exceptions.filter((item) => item.status === "open").length;
  const orderedAmount = store.orders.reduce((sum, order) => sum + Number(order.totalAmount), 0);
  return {
    totalRequests: store.requests.length,
    pendingApproval,
    pendingReceive,
    exceptionCount,
    orderedAmount,
    amountByStatus
  };
}

function bootstrap(store) {
  return {
    departments: store.departments,
    suppliers: store.suppliers,
    requests: store.requests.map((request) => decorateRequest(store, request)),
    orders: store.orders.map((order) => decorateOrder(store, order)),
    events: store.events.map((event) => decorateEvent(event, store)),
    stats: buildStats(store),
    statusLabels: STATUS_LABELS
  };
}

function canCreateOrder(store, request) {
  const selected = store.quotes.find((quote) => quote.id === request.selectedQuoteId);
  if (!selected) {
    return false;
  }
  const approvals = store.approvals.filter((approval) => approval.requestId === request.id);
  const total = quoteTotal(request, selected);
  const requiredRoles = total >= 5000 ? ["部门负责人", "财务审核"] : ["部门负责人"];
  return requiredRoles.every((role) => approvals.some((approval) => approval.role === role && approval.decision === "approved"));
}

function createOrderIfReady(store, request) {
  if (request.orderId || !canCreateOrder(store, request)) {
    return null;
  }
  const selected = store.quotes.find((quote) => quote.id === request.selectedQuoteId);
  const orderId = nextId(store, "order", "po");
  const order = {
    id: orderId,
    orderNo: `PO-${todayStamp()}-${String(store.counters.order).padStart(3, "0")}`,
    requestId: request.id,
    supplierId: selected.supplierId,
    quantity: Number(request.quantity),
    unitPrice: Number(selected.unitPrice),
    totalAmount: quoteTotal(request, selected),
    receivedQuantity: 0,
    status: "ordered",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  request.orderId = order.id;
  const prevStatus = request.status;
  request.status = "ordered";
  request.updatedAt = new Date().toISOString();
  store.orders.unshift(order);
  addEvent(store, "order", order.id, `采购单 ${order.orderNo} 已生成`, {
    operator: null,
    fromStatus: prevStatus,
    toStatus: "ordered",
    actionType: "create_order",
    details: { orderNo: order.orderNo, supplierId: order.supplierId, totalAmount: order.totalAmount, quantity: order.quantity }
  });
  addEvent(store, "request", request.id, `采购申请 ${request.requestNo} 已生成采购单 ${order.orderNo}`, {
    operator: null,
    fromStatus: prevStatus,
    toStatus: "ordered",
    actionType: "order_created",
    details: { orderId: order.id, orderNo: order.orderNo }
  });
  return order;
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(FRONTEND_DIR, safePath));
  if (!filePath.startsWith(FRONTEND_DIR)) {
    sendError(res, 403, "禁止访问该路径");
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendError(res, 404, "文件不存在");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(filePath)] || "text/plain; charset=utf-8" });
    res.end(content);
  });
}

async function handleApi(req, res, pathname) {
  const store = readStore();

  if (req.method === "GET" && pathname === "/api/bootstrap") {
    sendJson(res, 200, bootstrap(store));
    return;
  }

  const logsMatch = pathname.match(/^\/api\/requests\/([^/]+)\/logs$/);
  if (req.method === "GET" && logsMatch) {
    const requestId = logsMatch[1];
    const request = findRequest(store, requestId);
    if (!request) {
      sendError(res, 404, "采购申请不存在");
      return;
    }
    const logs = buildRequestLogs(store, requestId);
    sendJson(res, 200, { requestId, logs, total: logs.length });
    return;
  }

  if (req.method === "POST" && pathname === "/api/requests") {
    const payload = await readBody(req);
    const missing = requireFields(payload, ["itemName", "category", "department", "requester", "quantity", "budget", "neededDate", "reason"]);
    if (missing) {
      sendError(res, 400, missing);
      return;
    }
    const requestId = nextId(store, "request", "req");
    const request = {
      id: requestId,
      requestNo: `PR-${todayStamp()}-${String(store.counters.request).padStart(3, "0")}`,
      itemName: String(payload.itemName).trim(),
      category: String(payload.category).trim(),
      department: String(payload.department).trim(),
      requester: String(payload.requester).trim(),
      quantity: Number(payload.quantity),
      budget: Number(payload.budget),
      neededDate: String(payload.neededDate),
      reason: String(payload.reason).trim(),
      status: "quote_pending",
      selectedQuoteId: null,
      orderId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (!Number.isFinite(request.quantity) || request.quantity <= 0 || !Number.isFinite(request.budget) || request.budget <= 0) {
      sendError(res, 400, "数量和预算必须大于 0");
      return;
    }
    store.requests.unshift(request);
    addEvent(store, "request", request.id, `${request.requester} 提交采购申请 ${request.requestNo}`, {
      operator: request.requester,
      fromStatus: null,
      toStatus: "quote_pending",
      actionType: "create_request",
      details: { itemName: request.itemName, quantity: request.quantity, budget: request.budget }
    });
    writeStore(store);
    sendJson(res, 201, bootstrap(store));
    return;
  }

  const quoteMatch = pathname.match(/^\/api\/requests\/([^/]+)\/quotes$/);
  if (req.method === "POST" && quoteMatch) {
    const request = findRequest(store, quoteMatch[1]);
    if (!request) {
      sendError(res, 404, "采购申请不存在");
      return;
    }
    if (!["quote_pending", "pending_approval", "rejected"].includes(request.status)) {
      sendError(res, 409, "当前状态不能追加报价");
      return;
    }
    const payload = await readBody(req);
    const missing = requireFields(payload, ["supplierId", "unitPrice", "leadDays", "warranty"]);
    if (missing) {
      sendError(res, 400, missing);
      return;
    }
    const supplier = supplierById(store, payload.supplierId);
    if (!supplier) {
      sendError(res, 400, "供应商不存在");
      return;
    }
    const quote = {
      id: nextId(store, "quote", "quo"),
      requestId: request.id,
      supplierId: supplier.id,
      unitPrice: Number(payload.unitPrice),
      leadDays: Number(payload.leadDays),
      warranty: String(payload.warranty).trim(),
      note: String(payload.note || "").trim(),
      createdAt: new Date().toISOString()
    };
    if (!Number.isFinite(quote.unitPrice) || quote.unitPrice <= 0 || !Number.isFinite(quote.leadDays) || quote.leadDays <= 0) {
      sendError(res, 400, "报价单价和交付天数必须大于 0");
      return;
    }
    request.status = "quote_pending";
    request.updatedAt = new Date().toISOString();
    store.quotes.unshift(quote);
    addEvent(store, "request", request.id, `${supplier.name} 为 ${request.requestNo} 提交报价`, {
      operator: supplier.name,
      fromStatus: request.status,
      toStatus: "quote_pending",
      actionType: "add_quote",
      details: { supplierId: supplier.id, supplierName: supplier.name, unitPrice: quote.unitPrice, leadDays: quote.leadDays }
    });
    writeStore(store);
    sendJson(res, 201, bootstrap(store));
    return;
  }

  const selectQuoteMatch = pathname.match(/^\/api\/requests\/([^/]+)\/select-quote$/);
  if (req.method === "POST" && selectQuoteMatch) {
    const request = findRequest(store, selectQuoteMatch[1]);
    if (!request) {
      sendError(res, 404, "采购申请不存在");
      return;
    }
    const payload = await readBody(req);
    const quote = store.quotes.find((item) => item.id === payload.quoteId && item.requestId === request.id);
    if (!quote) {
      sendError(res, 400, "报价不存在或不属于该申请");
      return;
    }
    const prevStatus = request.status;
    const now = new Date().toISOString();
    request.selectedQuoteId = quote.id;
    request.selectedAt = now;
    request.status = "pending_approval";
    request.updatedAt = now;
    store.approvals = store.approvals.filter((approval) => approval.requestId !== request.id);
    const supplier = supplierById(store, quote.supplierId);
    addEvent(store, "request", request.id, `${request.requestNo} 选定 ${supplier.name} 报价，进入审批`, {
      operator: null,
      fromStatus: prevStatus,
      toStatus: "pending_approval",
      actionType: "select_quote",
      details: { supplierId: supplier.id, supplierName: supplier.name, quoteId: quote.id, unitPrice: quote.unitPrice }
    });
    writeStore(store);
    sendJson(res, 200, bootstrap(store));
    return;
  }

  const approveMatch = pathname.match(/^\/api\/requests\/([^/]+)\/approve$/);
  if (req.method === "POST" && approveMatch) {
    const request = findRequest(store, approveMatch[1]);
    if (!request) {
      sendError(res, 404, "采购申请不存在");
      return;
    }
    if (request.status !== "pending_approval") {
      sendError(res, 409, "只有待审批申请可以处理审批");
      return;
    }
    const payload = await readBody(req);
    const missing = requireFields(payload, ["role", "approver", "decision"]);
    if (missing) {
      sendError(res, 400, missing);
      return;
    }
    const decision = payload.decision === "rejected" ? "rejected" : "approved";
    store.approvals = store.approvals.filter((approval) => !(approval.requestId === request.id && approval.role === payload.role));
    const approval = {
      id: nextId(store, "approval", "apr"),
      requestId: request.id,
      role: String(payload.role).trim(),
      approver: String(payload.approver).trim(),
      decision,
      note: String(payload.note || "").trim(),
      createdAt: new Date().toISOString()
    };
    store.approvals.push(approval);
    const prevStatus = request.status;
    if (decision === "rejected") {
      request.status = "rejected";
      request.updatedAt = new Date().toISOString();
      addEvent(store, "request", request.id, `${approval.role} 驳回 ${request.requestNo}`, {
        operator: approval.approver,
        fromStatus: prevStatus,
        toStatus: "rejected",
        actionType: "approve_reject",
        details: { role: approval.role, decision: "rejected", note: approval.note }
      });
    } else {
      addEvent(store, "request", request.id, `${approval.role} 通过 ${request.requestNo}`, {
        operator: approval.approver,
        fromStatus: prevStatus,
        toStatus: prevStatus,
        actionType: "approve_pass",
        details: { role: approval.role, decision: "approved", note: approval.note }
      });
      createOrderIfReady(store, request);
    }
    writeStore(store);
    sendJson(res, 200, bootstrap(store));
    return;
  }

  const receiveMatch = pathname.match(/^\/api\/orders\/([^/]+)\/receive$/);
  if (req.method === "POST" && receiveMatch) {
    const order = findOrder(store, receiveMatch[1]);
    if (!order) {
      sendError(res, 404, "采购单不存在");
      return;
    }
    if (!["ordered", "partially_received"].includes(order.status)) {
      sendError(res, 409, "当前采购单不能继续收货");
      return;
    }
    const payload = await readBody(req);
    const missing = requireFields(payload, ["quantity", "inspector"]);
    if (missing) {
      sendError(res, 400, missing);
      return;
    }
    const quantity = Number(payload.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      sendError(res, 400, "收货数量必须大于 0");
      return;
    }
    if (order.receivedQuantity + quantity > order.quantity) {
      sendError(res, 409, "收货数量不能超过采购数量");
      return;
    }
    const receipt = {
      id: nextId(store, "receipt", "rec"),
      orderId: order.id,
      quantity,
      inspector: String(payload.inspector).trim(),
      note: String(payload.note || "").trim(),
      createdAt: new Date().toISOString()
    };
    store.receipts.unshift(receipt);
    const prevOrderStatus = order.status;
    order.receivedQuantity += quantity;
    const newOrderStatus = order.receivedQuantity === order.quantity ? "received" : "partially_received";
    order.status = newOrderStatus;
    order.updatedAt = new Date().toISOString();
    const request = findRequest(store, order.requestId);
    const prevRequestStatus = request.status;
    request.status = newOrderStatus;
    request.updatedAt = new Date().toISOString();
    addEvent(store, "order", order.id, `${order.orderNo} 收货 ${quantity} 件`, {
      operator: receipt.inspector,
      fromStatus: prevOrderStatus,
      toStatus: newOrderStatus,
      actionType: "receive_goods",
      details: { receivedQuantity: quantity, totalReceived: order.receivedQuantity, totalQuantity: order.quantity, note: receipt.note }
    });
    addEvent(store, "request", request.id, `采购申请 ${request.requestNo} 关联采购单收货 ${quantity} 件`, {
      operator: receipt.inspector,
      fromStatus: prevRequestStatus,
      toStatus: newOrderStatus,
      actionType: "order_received",
      details: { orderId: order.id, orderNo: order.orderNo, receivedQuantity: quantity }
    });
    writeStore(store);
    sendJson(res, 200, bootstrap(store));
    return;
  }

  const exceptionMatch = pathname.match(/^\/api\/orders\/([^/]+)\/exception$/);
  if (req.method === "POST" && exceptionMatch) {
    const order = findOrder(store, exceptionMatch[1]);
    if (!order) {
      sendError(res, 404, "采购单不存在");
      return;
    }
    const payload = await readBody(req);
    const missing = requireFields(payload, ["type", "description", "owner"]);
    if (missing) {
      sendError(res, 400, missing);
      return;
    }
    const exception = {
      id: nextId(store, "exception", "exp"),
      orderId: order.id,
      type: String(payload.type).trim(),
      description: String(payload.description).trim(),
      owner: String(payload.owner).trim(),
      status: "open",
      createdAt: new Date().toISOString()
    };
    store.exceptions.unshift(exception);
    const prevOrderStatus = order.status;
    order.status = "exception";
    order.updatedAt = new Date().toISOString();
    const request = findRequest(store, order.requestId);
    const prevRequestStatus = request.status;
    request.status = "exception";
    request.updatedAt = new Date().toISOString();
    addEvent(store, "order", order.id, `${order.orderNo} 登记异常：${exception.type}`, {
      operator: exception.owner,
      fromStatus: prevOrderStatus,
      toStatus: "exception",
      actionType: "register_exception",
      details: { exceptionType: exception.type, description: exception.description, owner: exception.owner }
    });
    addEvent(store, "request", request.id, `采购申请 ${request.requestNo} 关联采购单登记异常：${exception.type}`, {
      operator: exception.owner,
      fromStatus: prevRequestStatus,
      toStatus: "exception",
      actionType: "order_exception",
      details: { orderId: order.id, orderNo: order.orderNo, exceptionType: exception.type }
    });
    writeStore(store);
    sendJson(res, 201, bootstrap(store));
    return;
  }

  sendError(res, 404, "接口不存在");
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (parsedUrl.pathname.startsWith("/api/")) {
      await handleApi(req, res, parsedUrl.pathname);
      return;
    }
    serveStatic(req, res, parsedUrl.pathname);
  } catch (error) {
    sendError(res, 500, error.message || "服务异常");
  }
});

server.listen(PORT, () => {
  console.log(`rw-procure running at http://localhost:${PORT}`);
});
