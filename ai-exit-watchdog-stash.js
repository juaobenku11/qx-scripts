/*
 * AI 出口看门狗（Stash 模块脚本）
 * 版本：Stash v1.0（2026-11-29，逻辑改自圈X版 ai-exit-watchdog v2.0）
 *
 * 每 2 小时检查一次当前 AI 出口 IP：请求 chatgpt.com 的 trace，
 * 不指定节点，按分流规则走「AI服务」当前出口。
 * - 首次运行：发一份基准报告，之后安静值守
 * - 出口 IP 变了：报警一次（同一新 IP 不重复轰炸）
 * - 连续 2 次查不到出口 IP：通知一次“AI 出口无响应”；恢复后通知一次
 *
 * 与圈X版的差异：Stash 不提供读取策略组当前选中节点的接口，
 * 所以本版只盯出口 IP 本身，不区分“你换了节点”还是“机场换了落地”，
 * IP 变了就报，宁可多报一次，不漏报漂移。
 */

var STORE_KEY = "ai_watchdog_stash";
var FAIL_ALERT_AT = 2;
var UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function loadStore() {
  try { return JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) { return {}; }
}
function saveStore(o) {
  try { $persistentStore.write(JSON.stringify(o), STORE_KEY); } catch (e) {}
}

var store = loadStore();

$httpClient.get({
  url: "https://chatgpt.com/cdn-cgi/trace",
  headers: { "User-Agent": UA },
  timeout: 15
}, function (err, resp, data) {
  var ip = "";
  if (!err && data) {
    var m = String(data).match(/ip=([^\n]+)/);
    if (m) ip = m[1].trim();
  }

  if (!ip) {
    store.fails = (store.fails || 0) + 1;
    console.log("AI出口看门狗：本次未查到出口 IP（连续失败 " + store.fails + " 次）");
    if (store.fails >= FAIL_ALERT_AT && !store.downNotified) {
      $notification.post("⚠️ AI出口无响应", "连续 " + store.fails + " 次查不到 AI 出口 IP", "可能节点已失效或 Stash 未运行，请检查。若是你手动关了 Stash，忽略本条。");
      store.downNotified = true;
    }
    saveStore(store);
    $done();
    return;
  }

  if (store.downNotified) {
    $notification.post("AI出口看门狗", "✅ AI 出口已恢复响应", "当前出口 IP：" + ip);
    store.downNotified = false;
  }
  store.fails = 0;

  if (!store.booted) {
    store.booted = true;
    store.ip = ip;
    $notification.post("AI出口看门狗 · 已开启", "每 2 小时检查一次 AI 出口 IP", "当前出口 IP：" + ip + "\n之后只在出口 IP 变化、或连续查不到 IP 时才通知。");
  } else if (store.ip && ip !== store.ip) {
    $notification.post("⚠️ AI出口 IP 变化", "AI 出口 IP 与上次不同", "原出口 IP：" + store.ip + "\n现出口 IP：" + ip + "\n可能是你换了节点，也可能是机场在后台换了落地 IP。");
    store.ip = ip;
  }

  saveStore(store);
  $done();
});
