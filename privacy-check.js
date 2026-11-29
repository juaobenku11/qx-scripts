/*
 * 隐私检测（Stash 模块脚本）
 * 版本：Stash v1.0（2026-11-30）
 *
 * 查三件事（请求不指定节点，按分流规则走当前出口）：
 * 1. 出口信息：IP / 国家 / 城市 / ISP（ipwho.is）
 * 2. 出口类型：是否被标记为代理 / 机房 IP（proxycheck.io，尽力而为）
 * 3. DNS 泄露：服务端实际看到的解析器 IP 与国家（edns.ip-api.com）
 *    - 出口在国外、DNS 国家却是中国 → 疑似 DNS 泄露
 * 4. 直连泄露：本应走代理的请求出口却是中国 IP → 分流失效警告
 *
 * 两种模式（模块 argument 传入）：
 * - manual：手动运行，永远发完整报告
 * - cron：每 6 小时巡检，只在状态变坏/恢复时通知，安静值守
 *
 * 注：WebRTC 泄露是浏览器层面的，模块查不了，需在浏览器打开 ipleak.net 自测。
 */

var MODE = "cron";
try {
  if (typeof $argument !== "undefined" && $argument) {
    if (typeof $argument === "object" && $argument.mode) MODE = String($argument.mode);
    else if (typeof $argument === "string") { var mm = $argument.match(/mode=(\w+)/); if (mm) MODE = mm[1]; }
  }
} catch (e) {}

var STORE_KEY = "privacy_check_stash";
var UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function loadStore() { try { return JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) { return {}; } }
function saveStore(o) { try { $persistentStore.write(JSON.stringify(o), STORE_KEY); } catch (e) {} }
function get(url, cb) {
  $httpClient.get({ url: url, headers: { "User-Agent": UA }, timeout: 12 }, function (err, resp, data) {
    if (err || !data) return cb(null);
    try { cb(JSON.parse(data)); } catch (e) { cb(null); }
  });
}

var exitInfo = null, dnsInfo = null, typeInfo = null, pending = 2;
function step() { if (--pending === 0) report(); }

get("https://ipwho.is/", function (j) { if (j && j.success !== false && j.ip) exitInfo = j; step(); });
get("https://edns.ip-api.com/json", function (j) { if (j && j.dns) dnsInfo = j.dns; step(); });

function report() {
  // 出口类型需要先知道 IP，放到最后补查一次
  if (exitInfo && typeInfo === null && !report._tried) {
    report._tried = true;
    get("https://proxycheck.io/v2/" + exitInfo.ip + "?vpn=1", function (j) {
      try { typeInfo = (j && j[exitInfo.ip]) ? j[exitInfo.ip] : {}; } catch (e) { typeInfo = {}; }
      finish();
    });
    return;
  }
  finish();
}

function finish() {
  var store = loadStore();

  if (!exitInfo) {
    if (MODE === "manual") {
      $notification.post("隐私检测", "❌ 检测失败", "查不到出口信息，可能当前节点不通，换个节点再试。");
    } else {
      store.fails = (store.fails || 0) + 1;
      if (store.fails >= 2 && store.state !== "FAIL") {
        $notification.post("隐私巡检", "⚠️ 连续查不到出口信息", "可能节点已失效或 Stash 未运行，请检查。");
        store.state = "FAIL"; saveStore(store);
      } else { saveStore(store); }
    }
    $done(); return;
  }
  store.fails = 0;

  var ip = exitInfo.ip;
  var cc = (exitInfo.country_code || "").toUpperCase();
  var place = [exitInfo.country || "", exitInfo.city || ""].join(" ").trim();
  var isp = (exitInfo.connection && (exitInfo.connection.isp || exitInfo.connection.org)) || "未知";
  var isProxy = typeInfo && typeInfo.proxy === "yes";
  var ipType = typeInfo && typeInfo.type ? typeInfo.type : (isProxy ? "代理" : "未知");

  var dnsText = "未知", dnsCountry = "";
  if (dnsInfo) {
    dnsText = (dnsInfo.ip || "?") + "（" + (dnsInfo.geo || "?") + "）";
    dnsCountry = String(dnsInfo.geo || "").split(" - ")[0].trim();
  }
  var exitCountry = exitInfo.country || "";

  var problems = [];
  var state = "OK";
  if (cc === "CN") { problems.push("⚠️ 直连泄露：本应走代理的请求，出口却是中国 IP（" + ip + "），分流可能已失效"); state = "DIRECT_CN"; }
  if (dnsInfo && dnsCountry && exitCountry && dnsCountry !== exitCountry) {
    problems.push("⚠️ DNS 不一致：出口在" + exitCountry + "，DNS 解析器却在" + dnsCountry + "，疑似 DNS 泄露");
    if (state === "OK") state = "DNS_LEAK";
  }

  if (MODE === "manual") {
    var lines = [];
    lines.push("出口 IP：" + ip);
    lines.push("位置：" + place);
    lines.push("ISP：" + isp);
    lines.push("类型：" + ipType + (isProxy ? "（被标记为代理/机房，AI 风控敏感）" : ""));
    lines.push("DNS 解析器：" + dnsText);
    lines.push(problems.length ? problems.join("\n") : "✅ 未发现泄露：出口与 DNS 国家一致");
    $notification.post("隐私检测报告", place + " · " + ipType, lines.join("\n"));
  } else {
    if (state !== "OK" && store.state !== state) {
      $notification.post("隐私巡检告警", problems[0] ? problems[0].split("：")[0] : "状态异常", problems.join("\n") + "\n当前出口：" + ip + "（" + place + "）");
    } else if (state === "OK" && store.state && store.state !== "OK") {
      $notification.post("隐私巡检", "✅ 已恢复正常", "出口 " + ip + "（" + place + "），DNS 与出口国家一致。");
    }
    store.state = state; saveStore(store);
  }
  $done();
}
