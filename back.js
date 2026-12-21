// "← My page": on the practice pages, a way back to the student's own page (my-sets.html),
// shown only on a device where that page was opened (it keeps the student's link in localStorage).
(function () {
  try {
    var k = JSON.parse(localStorage.getItem('mySets') || 'null');
    if (!k || !k.s || !k.c) return;
    var a = document.createElement('a');
    a.href = '/my-sets.html?s=' + encodeURIComponent(k.s) + '&c=' + encodeURIComponent(k.c);
    a.textContent = '← My page';
    a.setAttribute('aria-label', 'Back to my page with all my tasks');
    a.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9999;background:#1F6F5B;color:#fff;text-decoration:none;font:500 15px/1 system-ui,-apple-system,Segoe UI,sans-serif;padding:12px 16px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.18)';
    var add = function () { document.body.appendChild(a); };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  } catch (e) { /* storage blocked: no link */ }
})();
