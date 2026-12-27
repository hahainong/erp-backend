# Reports — Benchmark & Gap Analysis

**Project:** `erp-backend` — NestJS 11 · Prisma 6 · PostgreSQL, shared-schema multi-tenant
**Date:** 2026-09-02
**Benchmarked against:** KiotViet (retail/POS) · Sapo + Nhanh.vn (omnichannel) · MISA AMIS Kế toán / Fast Accounting (statutory)
**Current surface:** `GET /api/v1/reports/*` — 16 routes across 8 services

---

## 0. How to read this document

| Section | Content |
|---|---|
| 1 | The report catalog those four products ship |
| 2 | What this codebase returns today |
| 3 | Coverage matrix — benchmark vs. reality |
| 4 | Defect inventory — verified line by line |
| 5 | Schema blockers — reports that are impossible with today's tables |
| 6 | Phase plan and which prompt file implements it |

**Verification caveat.** The competitor catalog below is compiled from product knowledge,
not from a live documentation crawl: outbound fetches to `kiotviet.vn` / `support.kiotviet.vn`
are blocked by this environment's egress allowlist, and web search returned no usable
product-documentation pages. Treat the Vietnamese report *names* as indicative and confirm
them against the client's own KiotViet/Sapo account before promising "parity". The gap
analysis itself does not depend on exact labels — it depends on the metrics and dimensions,
which are stable across all four products.

---

## 1. Benchmark catalog

### 1.1 KiotViet — the reference retail report tree

KiotViet organises reports into eight groups. Every report shares the same shell:
a date-range picker with presets (hôm nay, hôm qua, 7 ngày qua, tháng này, tháng trước),
a branch selector, "so sánh với kỳ trước", drill-down from a summary row to the source
documents, and Excel export.

| Group | Reports | Core metrics |
|---|---|---|
| **Cuối ngày** | Báo cáo cuối ngày | Hoá đơn, doanh thu, trả hàng, doanh thu thuần, tiền thu thực, thu/chi quỹ, tồn quỹ cuối ngày, top hàng bán |
| **Bán hàng** | theo thời gian · theo hàng hoá · theo nhóm hàng · theo khách hàng · theo nhân viên · theo kênh bán · theo hình thức thanh toán · lợi nhuận (theo hoá đơn / theo hàng hoá) · bảng kê hoá đơn | Doanh thu, giảm giá, trả hàng, doanh thu thuần, giá vốn, lợi nhuận gộp, tỷ suất LN |
| **Hàng hoá** | xuất nhập tồn · thẻ kho (chi tiết XNK) · tồn kho & giá trị tồn · hàng bán chạy · hàng bán chậm / không phát sinh · vượt–dưới định mức tồn · kiểm kho · chuyển hàng giữa chi nhánh | Tồn đầu, nhập, xuất, tồn cuối (số lượng **và** giá trị), vòng quay tồn kho |
| **Khách hàng** | công nợ (tổng hợp / chi tiết) · doanh thu theo khách hàng · theo nhóm khách | Nợ đầu kỳ, phát sinh, đã thu, nợ cuối kỳ, tuổi nợ 0–30/31–60/61–90/>90 |
| **Nhà cung cấp** | nhập hàng theo NCC · công nợ NCC (tổng hợp / chi tiết) · trả hàng NCC | Nợ đầu kỳ, phát sinh, đã trả, nợ cuối kỳ |
| **Nhân viên** | doanh thu theo nhân viên · hoa hồng (theo hoá đơn / theo hàng hoá) · báo cáo ca làm việc | Doanh thu thuần, số hoá đơn, hoa hồng, ca/quỹ đầu–cuối ca |
| **Đặt hàng** | đơn đặt hàng theo thời gian / hàng hoá / khách hàng / trạng thái | SL đặt, SL đã giao, còn lại, tỷ lệ huỷ |
| **Trả hàng** | trả hàng theo thời gian / hàng hoá / khách hàng | SL trả, giá trị trả, lý do |
| **Tài chính** | sổ quỹ (thu/chi) · kết quả kinh doanh · thu chi theo loại | Tồn đầu, thu, chi, tồn cuối; doanh thu → giá vốn → chi phí → lợi nhuận |

### 1.2 Sapo / Nhanh.vn — what omnichannel adds on top

- **Doanh thu theo kênh bán** — POS, website, Shopee, Lazada, TikTok Shop, Facebook. Needs a
  `channel` dimension on the sales document.
- **Đối soát vận chuyển / COD** — shipping fee charged vs. collected, COD outstanding per carrier.
- **Báo cáo khuyến mại** — revenue and margin attributable to each promotion.
- **Báo cáo theo chi nhánh / kho** — every sales and stock report sliced by branch.
- **Báo cáo giá vốn** — explicit costing method (bình quân gia quyền or FIFO) and a valuation
  report that reconciles to the inventory balance.
- **Nguồn đơn / telesale** (Nhanh.vn) — lead source attribution on the order.

### 1.3 MISA AMIS Kế toán / Fast — the statutory layer

These are the reports an accountant signs. Codes follow Thông tư 133/2016 (SME) and
Thông tư 200/2014.

| Report | VN name | Source of truth |
|---|---|---|
| General journal | Sổ nhật ký chung (S03a) | `JournalEntry` + `JournalLine` |
| General ledger | Sổ cái (S03b) | `JournalLine` grouped by account, with opening balance |
| Account detail ledger | Sổ chi tiết tài khoản | `JournalLine` for one account |
| Trial balance | Bảng cân đối số phát sinh | `JournalLine`: opening Dr/Cr, period Dr/Cr, closing Dr/Cr |
| Balance sheet | Bảng cân đối kế toán (B01-DNN) | `JournalLine` as of a date |
| Income statement | Báo cáo kết quả hoạt động kinh doanh (B02-DNN) | `JournalLine`, revenue/expense accounts |
| Cash flow (direct) | Báo cáo lưu chuyển tiền tệ (B03-DNN) | Cash movements classified by activity |
| Cash book | Sổ quỹ tiền mặt (S05-DNN) | `CashTransaction` on CASH funds |
| Bank book | Sổ tiền gửi ngân hàng (S06-DNN) | `CashTransaction` on BANK funds |
| AR/AP detail | Sổ chi tiết công nợ phải thu 131 / phải trả 331 | Debt sub-ledger per partner |
| Stock card | Thẻ kho / sổ chi tiết vật tư (S07/S08) | `InventoryTxn` with running balance and value |
| Stock summary | Bảng tổng hợp nhập xuất tồn | `InventoryTxn` + opening snapshot |
| VAT listings | Bảng kê hoá đơn bán ra / mua vào | Invoice headers with tax columns |

**The structural lesson from this column:** every statutory report reads from the general
ledger, not from ad-hoc aggregates over sales/stock tables. Today only cash transactions post
journal entries (`cash-gl-posting.service.ts`). Until sales invoices, purchase invoices and
inventory issues also post, a balance sheet cannot be produced honestly — see §5.

---

## 2. What this codebase returns today

`src/modules/reports/` — 1 controller, 8 services, 16 routes, 1 unused DTO.

| Route | Service method | Honest verdict |
|---|---|---|
| `GET /reports/cash-ledger` | `CashReportService.getCashLedger` | **Correct.** Delegates to `CashTransactionsService.getLedgerSummary` — SQL `groupBy`, Decimal, real opening/closing carry-forward |
| `GET /reports/bank-ledger` | `getBankLedger` | **Correct** per fund; N+1 by fund, ignores `openingDate`, drops inactive funds |
| `GET /reports/end-of-day` | `SalesReportService.getEndOfDay` | Partial — returns are hard-coded 0, `netRevenue === grossRevenue`, filters `createdAt`, server-local `setHours` |
| `GET /reports/sales/by-period` | `getSalesByPeriod` | Partial — JS grouping, Sunday-based weeks, no discount/return, counts CANCELLED |
| `GET /reports/sales/profit` | `getSalesProfit` | **Wrong** — COGS = selling price × qty, then allocated pro-rata across periods |
| `GET /reports/sales/by-employee` | `getSalesByEmployee` | **Fabricated** — every invoice attributed to a synthetic `'system'` employee |
| `GET /reports/orders` | `OrderReportService.getOrders` | Partial — `employeeId` silently ignored, `processingDays` structurally 0, `avgOrderValue` includes cancelled |
| `GET /reports/items/sales` | `ItemReportService.getItemSales` | Partial — no status filter, `netRevenue` duplicates gross |
| `GET /reports/items/profit` | `getItemProfit` | **Wrong** — `unitCost = price * 0.7`; every margin is a hard-coded 30% |
| `GET /reports/items/stock-movement` | `getStockMovement` | **Wrong** — opening always 0, TRANSFER/ADJUSTMENT both booked outbound, warehouse filter only matches `fromWhId` |
| `GET /reports/items/stock-movement-detail` | `getStockMovementDetail` | **Wrong** — running balance starts at 0, TRANSFER vanishes |
| `GET /reports/customers/sales` | `CustomerReportService.getCustomerSales` | Partial — segmentation keyed to `new Date()` not the period |
| `GET /reports/customers/debt` | `getCustomerDebt` | **Fabricated aging** — buckets are 50/30/15/5 % splits; `openingBalance` hard-coded ZERO |
| `GET /reports/suppliers/purchases` | `SupplierReportService.getSupplierPurchases` | Partial — `avgLeadTimeDays = 3`, cancellations reported as returns |
| `GET /reports/suppliers/debt` | `getSupplierDebt` | **Fabricated aging**, same as customers; no `supplierId` filter |
| `GET /reports/employees/sales` · `/commission` | `EmployeeReportService` | **Fabricated** — synthetic `'system'` row; `paidCommission: 0` |
| `GET /reports/financial/pnl` | `FinancialReportService.getPnl` | **Wrong COGS** (selling price), tax/discount/other hard-coded ZERO, prior period overlaps current |
| `GET /reports/financial/cashflow` | `getCashflow` | **Correct** for operating/financing; investing structurally ZERO |
| `GET /reports/financial/balance-sheet` | `getBalanceSheet` | **Fabricated** — inventory = Σ list price × 10; equity split 50/50; AR/AP ignore `asOfDate` |
| `GET /reports/financial/ledger` | `getLedger` | Mislabelled — a journal listing, not a sổ cái; `entryCode = uuid.slice(0,8)` |

<!--CHUNK3-->

