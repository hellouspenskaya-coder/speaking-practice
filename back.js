// "← My page": on the practice pages, a way back to the student's own page (my-sets.html), at the top,
// shown only on a device where that page was opened (it keeps the student's link in localStorage).
(function () {
  try {
    var k = JSON.parse(localStorage.getItem('mySets') || 'null');
    if (!k || !k.s || !k.c) return;
    var bar = document.createElement('div');
    bar.style.cssText = 'position:sticky;top:0;z-index:9999;display:flex;justify-content:center;padding:8px 12px;background:inherit';
    var inner = document.createElement('div');
    inner.style.cssText = 'width:100%;max-width:760px';
    var a = document.createElement('a');
    a.href = '/my-sets.html?s=' + encodeURIComponent(k.s) + '&c=' + encodeURIComponent(k.c);
    a.textContent = '← My page';
    a.setAttribute('aria-label', 'Back to my page with all my tasks');
    a.style.cssText = 'display:inline-flex;align-items:center;min-height:40px;background:#1F6F5B;color:#fff;text-decoration:none;font:500 15px/1 system-ui,-apple-system,Segoe UI,sans-serif;padding:0 16px;border-radius:999px';
    inner.appendChild(a); bar.appendChild(inner);
    var add = function () { document.body.insertBefore(bar, document.body.firstChild); };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  } catch (e) { /* storage blocked: no link */ }
})();
