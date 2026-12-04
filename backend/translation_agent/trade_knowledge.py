"""Bilingual transaction vocabulary used to ground, never to substitute for, a speaker's words."""

from dataclasses import dataclass
from functools import lru_cache
import re
import unicodedata


@dataclass(frozen=True)
class TradeEntry:
    id: str
    category: str
    terms: tuple[str, ...]
    definition: str
    risk_signal: str


TRADE_KNOWLEDGE = (
    TradeEntry("po", "订单与排产", ("PO", "purchase order", "采购订单", "正式订单"),
               "买方向卖方发出的采购订单。", "审批中未必已生效，核实签发日期、数量与取消责任。"),
    TradeEntry("pi", "订单与排产", ("PI", "proforma invoice", "形式发票"),
               "成交前列明拟议价格及条件的单据。", "确认哪些条件已获接受，避免当作正式付款凭证。"),
    TradeEntry("moq", "订单与排产", ("MOQ", "minimum order quantity", "起订量", "起订数"),
               "供应商接受订单的最低数量。", "更小批量能否沿用阶梯报价需单独确认。"),
    TradeEntry("lead_time", "订单与排产", ("lead time", "delivery lead time", "生产周期", "交期", "as soon as possible"),
               "从约定起点至生产或交付的时长。", "约定以到款、确认样品还是下单起算，以及发货或到货终点。"),
    TradeEntry("capacity", "订单与排产", ("capacity reservation", "reserve the production capacity", "hold the slot", "production capacity", "预留产能", "锁定产能", "保留排期"),
               "在正式订单前为买方留出生产资源。", "核实保留至何日、定金及取消后如何释放排期。"),
    TradeEntry("forecast", "订单与排产", ("forecast", "firm order", "rolling forecast", "预测订单", "大单", "future orders", "larger orders"),
               "需求预测表达预期，正式订单约定可履行的数量及条件。", "将未来放量与已承诺采购量区分，确认折扣前提。"),
    TradeEntry("trial", "订单与排产", ("trial order", "test order", "试单"),
               "先以小批量验证产品或市场。", "后续订单的数量和时间尚待确认。"),
    TradeEntry("sample", "订单与排产", ("golden sample", "approved sample", "sample", "封样", "样品"),
               "经双方确认的样品可作为量产验收依据。", "标明样品版本、允许公差及保管人。"),
    TradeEntry("tooling", "订单与排产", ("tooling", "mold fee", "mould fee", "模具费", "开模费"),
               "为专用生产模具或工装支付的费用。", "付款不必然决定所有权，明确维护、退还与摊销。"),
    TradeEntry("oem", "订单与排产", ("OEM", "代工"),
               "依委托方规格或品牌制造。", "确定图纸、品牌授权和质量责任。"),
    TradeEntry("odm", "订单与排产", ("ODM", "设计制造"),
               "供应商承担设计及生产。", "列明既有设计、定制成果和许可范围。"),
    TradeEntry("oa", "报价与付款", ("OA", "open account", "赊销"),
               "先交货后于约定账期付款。", "卖方承担买方信用风险，需确认额度与准确到期日。"),
    TradeEntry("tt", "报价与付款", ("T/T", "telegraphic transfer", "wire transfer", "电汇"),
               "银行转账支付方式。", "支付方式本身不决定付款时点、到账或费用承担。"),
    TradeEntry("lc", "报价与付款", ("L/C", "letter of credit", "irrevocable credit", "不可撤销信用证", "信用证"),
               "银行依相符交单承担信用证项下的付款承诺。", "核对证面要求、交单期限和是否能提供所需单据。"),
    TradeEntry("sight", "报价与付款", ("at sight", "sight LC", "即期"),
               "相符交单后按即期条件付款。", "交单与实际可用资金仍有时间差。"),
    TradeEntry("usance", "报价与付款", ("usance", "deferred payment", "远期信用证"),
               "在规定的未来到期日付款。", "确认起算日和融资贴息承担。"),
    TradeEntry("dp", "报价与付款", ("D/P", "documents against payment", "付款交单"),
               "银行依托收指示在付款后交付单据。", "买方拒付或弃货时应有处理方案。"),
    TradeEntry("da", "报价与付款", ("D/A", "documents against acceptance", "承兑交单"),
               "买方承兑远期汇票后取得单据。", "承兑并非到账，核实到期兑付能力。"),
    TradeEntry("deposit", "报价与付款", ("deposit", "down payment", "advance payment", "定金", "预付款"),
               "成交后先支付部分款项。", "确认金额、到账条件及取消后的处理。"),
    TradeEntry("balance", "报价与付款", ("balance payment", "remaining balance", "尾款", "余款"),
               "扣除预付款后仍待结算的金额。", "区分发货前、见单或验收后付款。"),
    TradeEntry("credit_period", "报价与付款", ("credit period", "payment term", "payment terms", "账期", "到期日", "net 30", "net 60"),
               "延期付款的期限和起算规则。", "明确天数、起算事件以及是否按自然日计算。"),
    TradeEntry("invoice_date", "报价与付款", ("invoice date", "invoice issue date", "发票日", "开票日", "发票开具日"),
               "发票签发日期，可用作账期起点。", "开票日与买方收票日可能不同。"),
    TradeEntry("bl_date", "报价与付款", ("B/L date", "bill of lading date", "提单日", "装船日"),
               "提单签发日及装船日期可能不同。", "确认具体采用哪个单据日期作为到期依据。"),
    TradeEntry("delivery_date", "报价与付款", ("delivery date", "receipt date", "交货日", "收货日", "签收日"),
               "交货、到货和签收是不同事件。", "约定凭何种单据证明事件已经发生。"),
    TradeEntry("pay_when_paid", "报价与付款", ("pay-when-paid", "customer pays us", "once we get paid", "下游回款", "客户付款后", "背靠背回款"),
               "将本次付款与买方收到第三方款项绑定。", "下游迟付可能使到期日不确定，应确认最迟付款日。"),
    TradeEntry("bank_change", "报价与付款", ("bank details", "bank account has changed", "new account", "change of beneficiary", "BEC", "新账户", "账户变更", "银行信息已变更"),
               "收款指示变更会影响资金最终流向。", "通过原有可信渠道独立核验收款主体和授权。"),
    TradeEntry("chargeback", "报价与付款", ("chargeback", "拒付", "退单"),
               "支付机构根据争议规则冲回已付金额。", "保留授权和交付证据，确认争议期限。"),
    TradeEntry("retention", "报价与付款", ("retention money", "holdback", "质保金", "保留金"),
               "暂扣部分价款作为履约或质保保障。", "明确比例、释放日期和可扣减依据。"),
    TradeEntry("quote", "报价与付款", ("quoted price", "quotation", "quoted unit price", "报价", "原单价"),
               "在特定数量、交付或期限条件下报出的价格。", "核对有效期、币种和价格所对应的批量。"),
    TradeEntry("exw", "交付与保险", ("EXW", "ex works", "工厂交货"),
               "卖方在指定地点将货物置于买方处置。", "约清装车协助和出口手续的可行性。"),
    TradeEntry("fca", "交付与保险", ("FCA", "free carrier", "货交承运人"),
               "在约定地点向买方指定承运人或其他人交付。", "精确写明交付地点及装卸安排。"),
    TradeEntry("fas", "交付与保险", ("FAS", "free alongside ship", "船边交货"),
               "在指定装运港船边交货。", "装船费用和装运衔接需与港口安排一致。"),
    TradeEntry("fob", "交付与保险", ("FOB", "free on board", "船上交货"),
               "在指定装运港装上买方指定船舶时交货。", "明确装运港、船期和装船风险分界。"),
    TradeEntry("cfr", "交付与保险", ("CFR", "cost and freight", "成本加运费"),
               "卖方支付到目的港运费，风险在装运港装船时转移。", "运费终点与风险分界不同，确认保险安排。"),
    TradeEntry("cif", "交付与保险", ("CIF", "cost insurance and freight", "成本保险费加运费"),
               "卖方承担至目的港的运费并按规则投保；风险在装运港装船时转移。", "安全到达并非当然由卖方保证，需核实港口、版本与保险条件。"),
    TradeEntry("cpt", "交付与保险", ("CPT", "carriage paid to", "运费付至"),
               "卖方安排到指定目的地的运输，在约定交付点交承运人。", "约定交付点，防止把运费终点视为风险转移点。"),
    TradeEntry("cip", "交付与保险", ("CIP", "carriage and insurance paid to", "运费保险费付至"),
               "卖方支付运输与保险，风险在向承运人交付时转移。", "确认保险范围与被保险人权益。"),
    TradeEntry("dap", "交付与保险", ("DAP", "delivered at place", "目的地交货"),
               "在指定目的地将待卸货物置于买方处置。", "约清卸货和进口清关的安排。"),
    TradeEntry("dpu", "交付与保险", ("DPU", "delivered at place unloaded", "卸货地交货"),
               "在指定地点卸货后交付。", "卖方应确认有条件、安全地完成卸货。"),
    TradeEntry("ddp", "交付与保险", ("DDP", "delivered duty paid", "完税后交货"),
               "卖方承担进口清关及相关税费后在约定地点交付。", "核实当地进口申报资格与税费承担。"),
    TradeEntry("ior", "交付与保险", ("IOR", "importer of record", "登记进口商"),
               "依法负责当地进口申报的主体。", "确认指定主体同意并具备履责资格。"),
    TradeEntry("insurance", "交付与保险", ("all risks", "ICC(A)", "ICC(B)", "ICC(C)", "deductible", "一切险", "免赔额", "除外责任"),
               "不同货运险条款约定承保风险、除外责任及赔付条件。", "一切险并不覆盖全部损失，需核对免赔额与索赔证据。"),
    TradeEntry("risk_transfer", "交付与保险", ("risk transfer", "risk transfers", "arrive safely", "风险转移", "安全抵达"),
               "货物毁损或灭失风险由一方转至另一方的约定节点。", "与运费、所有权和付款时间分别核对。"),
    TradeEntry("hs", "物流清关与单证", ("HS code", "tariff classification", "commodity code", "HS编码", "海关编码", "商品归类"),
               "按商品特征、材质、功能及用途确定关税归类。", "历史通关顺利不能替代当前商品核验。"),
    TradeEntry("bl", "物流清关与单证", ("B/L", "bill of lading", "提单"),
               "承运人签发的海运单据，记录收货或装船情况。", "核对收货人、正本控制及放货条件。"),
    TradeEntry("clean_bl", "物流清关与单证", ("clean B/L", "clean bill of lading", "清洁提单"),
               "未载明货物或包装表面不良批注的提单。", "核查货况与证面要求，不能证明货物内在质量。"),
    TradeEntry("telex", "物流清关与单证", ("telex release", "电放"),
               "按承运人认可流程授权目的港放货。", "确认款项和授权，再安排放货。"),
    TradeEntry("awb", "物流清关与单证", ("AWB", "air waybill", "空运单"),
               "记录航空运输合同和收货事实的单据。", "通常不具可转让物权凭证作用，关注付款控制。"),
    TradeEntry("packing", "物流清关与单证", ("packing list", "装箱单"),
               "列明包装、件数、重量及明细。", "与商业发票、运输单据核对一致。"),
    TradeEntry("invoice", "物流清关与单证", ("commercial invoice", "商业发票"),
               "用于贸易结算和申报的货物金额及交易明细。", "核验币种、数量及交易条件。"),
    TradeEntry("origin", "物流清关与单证", ("CO", "certificate of origin", "Form A", "Form E", "原产地证"),
               "证明货物原产地的单证，优惠资格取决于适用规则。", "出货国不必然等于原产国，核对适用资格。"),
    TradeEntry("discrepancy", "物流清关与单证", ("discrepancy", "discrepancies", "单证不符", "不符点"),
               "提交的单据与信用证条款等要求不一致。", "可能延迟付款，明确改单、豁免与费用责任。"),
    TradeEntry("underdeclare", "物流清关与单证", ("lower value", "undervaluation", "declare less", "低报", "低报货值"),
               "申报货值可能低于应申报的实际完税价格基础。", "核对真实交易单据，避免虚假申报。"),
    TradeEntry("demurrage", "物流清关与单证", ("demurrage", "detention", "滞港费", "滞箱费"),
               "超过约定免费期的港区占用或设备超期使用费用。", "明确免费期、计费口径与承担方。"),
    TradeEntry("eta", "物流清关与单证", ("ETA", "estimated time of arrival", "预计到港"),
               "预计抵达时间。", "估计时间与保证到达日期不同。"),
    TradeEntry("etd", "物流清关与单证", ("ETD", "estimated time of departure", "预计离港"),
               "预计离港时间。", "结合截关、装运窗口核实实际可行性。"),
    TradeEntry("aql", "质检与售后", ("AQL", "acceptance quality limit", "抽样验收", "抽检标准"),
               "用抽样方案和接收质量限判断检验批是否接收。", "明确检验水平、缺陷等级和抽样方案。"),
    TradeEntry("psi", "质检与售后", ("pre-shipment inspection", "装前验货", "出货前验货"),
               "装运前按约定标准检验待出货批次。", "确认检验主体、费用和不合格后的处置。"),
    TradeEntry("arrival", "质检与售后", ("inspection upon arrival", "subject to approval", "upon satisfaction", "到货验收", "满意后"),
               "货到后依约进行检验或确认。", "主观验收条件会推迟回款，明确标准和时限。"),
    TradeEntry("warranty", "质检与售后", ("warranty", "质保期", "保修"),
               "对约定期间内特定故障或缺陷提供补救。", "区分起算日、覆盖范围与往返运费。"),
    TradeEntry("rma", "质检与售后", ("RMA", "return merchandise authorization", "返修授权", "退货授权"),
               "通过编号或流程授权退回商品。", "核实退运、仓储及税费承担。"),
    TradeEntry("defect", "质检与售后", ("defect rate", "failure rate", "不良率", "缺陷率"),
               "特定范围内缺陷件与检验数量之比。", "确认分母、抽样方法及缺陷判定。"),
    TradeEntry("rework", "质检与售后", ("rework", "返工"),
               "重新加工以达到约定标准。", "确认再检时限、成本与返工后处理。"),
    TradeEntry("credit_note", "质检与售后", ("credit note", "贷项通知单", "贷项凭证"),
               "记录退款、折让或冲减应收的凭证。", "明确抵扣对象、时限与金额。"),
    TradeEntry("trademark", "授权与合同", ("trademark", "written authorization", "商标", "书面授权"),
               "使用标志的授权应覆盖具体主体、产品、用途和地域。", "确认授权链、期限与标识版本后再投产。"),
    TradeEntry("exclusivity", "授权与合同", ("exclusivity", "exclusive distributor", "独家", "排他代理"),
               "在特定市场或渠道授予排他销售权。", "设定地域、最低采购量及退出条件。"),
    TradeEntry("nda", "授权与合同", ("NDA", "NNN", "non-disclosure", "保密协议", "保密义务"),
               "约定保密义务；NNN还可包含禁止使用和规避条款。", "核实信息范围、用途、例外和义务期限。"),
    TradeEntry("noncompete", "授权与合同", ("non-compete", "noncompete", "竞业限制"),
               "在约定范围内限制竞争行为。", "确认范围、期限及当地适用性。"),
    TradeEntry("force_majeure", "授权与合同", ("force majeure", "不可抗力"),
               "规定特定不可控制事件下的履约处理。", "核实因果关系、通知及减损要求。"),
    TradeEntry("damages", "授权与合同", ("liquidated damages", "违约金", "约定损害赔偿"),
               "合同预先约定违约时的赔偿计算方式。", "核实触发条件、上限和适用法律。"),
    TradeEntry("arbitration", "授权与合同", ("arbitration", "governing law", "仲裁", "准据法", "适用法律"),
               "适用法律与争议解决机制分别约定。", "确认仲裁机构、仲裁地和语言，避免条款冲突。"),
)

def normalize(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


@lru_cache(maxsize=None)
def alias_pattern(term: str) -> re.Pattern:
    value = normalize(term)
    # ASCII abbreviations must match whole tokens, including when next to Chinese.
    left = r"(?<![a-z0-9])" if value[0].isascii() and value[0].isalnum() else ""
    right = r"(?![a-z0-9])" if value[-1].isascii() and value[-1].isalnum() else ""
    return re.compile(left + re.escape(value) + right)


def search_knowledge(original: str, recent: list[str], limit: int = 8) -> list[TradeEntry]:
    current = normalize(original)
    history = normalize("\n".join(recent))
    ranked = []
    for entry in TRADE_KNOWLEDGE:
        direct = prior = 0
        for term in entry.terms:
            pattern = alias_pattern(term)
            if pattern.search(current):
                direct = max(direct, len(term))
            elif pattern.search(history):
                prior = max(prior, len(term))
        if direct or prior:
            ranked.append((direct, prior, entry))
    ranked.sort(key=lambda match: match[:2], reverse=True)
    return [entry for _, _, entry in ranked[:limit]]
