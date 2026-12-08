// "Website in testing" notice.
// While SITE_IN_TESTING is true, public pages show a notice in the middle of the screen saying the site is
// still being tested, with the hub's email for help. Everything keeps working: the visitor taps
// "Continue to the website" and the notice stays closed on that device for 7 days.
// To remove the notice for everyone: change true to false below (or remove this script from the pages).
(function () {
  var SITE_IN_TESTING = true;
  if (!SITE_IN_TESTING) return;

  var KEY = 'sch_notice_closed', DAYS = 7;
  function closedRecently() {
    try { var t = Number(localStorage.getItem(KEY)); return t && Date.now() - t < DAYS * 864e5; } catch (e) { return false; }
  }
  function remember() { try { localStorage.setItem(KEY, String(Date.now())); } catch (e) { /* private mode */ } }
  if (closedRecently()) return;

  function ready(fn) { document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn) : fn(); }
  ready(function () {
    var css = document.createElement('style');
    css.textContent =
      '#schTest{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;' +
      'background:rgba(18,52,59,.6);font-family:Inter,system-ui,sans-serif}' +
      '#schTest .box{background:#fff;color:#14323a;max-width:440px;width:100%;border-radius:20px;padding:28px 24px 22px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.3)}' +
      '#schTest img{width:110px;height:auto;margin:0 auto 12px;display:block}' +
      '#schTest .tag{display:inline-block;background:#fff4d6;color:#9a6700;font-weight:700;font-size:13px;letter-spacing:.06em;text-transform:uppercase;padding:6px 12px;border-radius:999px}' +
      '#schTest h1{font:800 24px/1.25 "DM Sans",Inter,sans-serif;margin:12px 0 10px}' +
      '#schTest p{margin:0 0 12px;font-size:16px;line-height:1.55;color:#3c5257}' +
      '#schTest a{color:#1f7a6c;font-weight:600;word-break:break-word}' +
      '#schTest button{margin-top:6px;width:100%;border:0;border-radius:12px;background:#e4572e;color:#fff;font:700 17px Inter,sans-serif;padding:14px 18px;cursor:pointer}' +
      '#schTest button:focus-visible{outline:3px solid #12343b;outline-offset:3px}';
    document.head.appendChild(css);

    var root = location.pathname.split('/').filter(Boolean).length ? '../' : '';
    var o = document.createElement('div');
    o.id = 'schTest';
    o.setAttribute('role', 'dialog');
    o.setAttribute('aria-modal', 'true');
    o.setAttribute('aria-labelledby', 'schTestTitle');
    o.innerHTML =
      '<div class="box">' +
      '<img src="' + root + 'images/hub-logo.png" alt="Staffordshire Community Hub">' +
      '<span class="tag">New website</span>' +
      '<h1 id="schTestTitle">This website is still being tested</h1>' +
      '<p>Our new website is in testing and development. You can use everything on it, but some things may still change.</p>' +
      '<p>If anything doesn\'t work or you need help, please email <a href="mailto:info@staffordshirecommunityhub.org">info@staffordshirecommunityhub.org</a>.</p>' +
      '<button type="button" id="schTestOk">Continue to the website</button>' +
      '</div>';
    document.body.appendChild(o);
    var prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    function onKey(e) { if (e.key === 'Escape') close(); }
    function close() {
      remember();
      o.remove();
      document.documentElement.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
    }
    document.getElementById('schTestOk').addEventListener('click', close);
    o.addEventListener('click', function (e) { if (e.target === o) close(); });
    document.addEventListener('keydown', onKey);
    document.getElementById('schTestOk').focus();
  });
})();
