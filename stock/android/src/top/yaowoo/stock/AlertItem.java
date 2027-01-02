package top.yaowoo.stock;

import org.json.JSONArray;
import org.json.JSONObject;

/** /api/alerts 返回的一条提醒（原生模型；API 字段对齐 src/lib/alerts.js） */
final class AlertItem {
    String id = "";
    String type = "buy";      // buy / sell
    String kind = "buy";       // buy / sell-stop / sell-target1 / sell-target2
    String symbol = "";
    String code = "";
    String name = "";
    String action = "";
    String why = "";
    String title = "";
    String body = "";
    long at = 0;

    double price = 0;
    Double changePct = null;
    Double triggerPrice = null;
    Double stopLoss = null;
    Double target1 = null;
    Double riskAmount = null;
    Double riskPct = null;
    Double estCost = null;
    Double avgCost = null;
    Double pnl = null;
    Double proceeds = null;
    int qty = 0;
    int shares = 0;
    boolean all = false;
    double[] targets = new double[0];
    double[] buyZone = new double[0];

    static AlertItem from(JSONObject o) {
        AlertItem a = new AlertItem();
        a.id = o.optString("id", "");
        a.type = o.optString("type", "buy");
        a.kind = o.optString("kind", a.type);
        a.symbol = o.optString("symbol", "");
        a.code = o.optString("code", "");
        a.name = o.optString("name", "");
        a.action = o.optString("action", "");
        a.why = o.optString("why", "");
        a.title = o.optString("title", "");
        a.body = o.optString("body", "");
        a.at = o.optLong("at", System.currentTimeMillis());
        a.price = o.optDouble("price", 0);
        a.changePct = num(o, "changePct");
        a.triggerPrice = num(o, "triggerPrice");
        a.stopLoss = num(o, "stopLoss");
        a.target1 = num(o, "target1");
        a.riskAmount = num(o, "riskAmount");
        a.riskPct = num(o, "riskPct");
        a.estCost = num(o, "estCost");
        a.avgCost = num(o, "avgCost");
        a.pnl = num(o, "pnl");
        a.proceeds = num(o, "proceeds");
        a.qty = o.optInt("qty", 0);
        a.shares = o.optInt("shares", o.optInt("qty", 0));
        a.all = o.optBoolean("all", false);
        a.targets = arr(o.optJSONArray("targets"));
        a.buyZone = arr(o.optJSONArray("buyZone"));
        return a;
    }

    private static Double num(JSONObject o, String key) {
        if (!o.has(key) || o.isNull(key)) return null;
        double v = o.optDouble(key, Double.NaN);
        return Double.isNaN(v) ? null : v;
    }

    private static double[] arr(JSONArray a) {
        if (a == null) return new double[0];
        double[] out = new double[a.length()];
        int n = 0;
        for (int i = 0; i < a.length(); i++) {
            double v = a.optDouble(i, Double.NaN);
            if (!Double.isNaN(v) && v > 0) out[n++] = v;
        }
        double[] res = new double[n];
        System.arraycopy(out, 0, res, 0, n);
        return res;
    }
}
