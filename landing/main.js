/* Colophon landing: copy-to-clipboard for command cards. No tracking, no network. */
(function () {
  var buttons = document.querySelectorAll('[data-copy]');
  Array.prototype.forEach.call(buttons, function (btn) {
    btn.addEventListener('click', function () {
      var code = btn.parentNode.querySelector('code');
      var text = code ? code.textContent.replace(/^\$\s*/, '') : '';
      var reset = function (label) {
        btn.textContent = label;
        setTimeout(function () { btn.textContent = 'Copy'; }, 1600);
      };
      var fallback = function () {
        try {
          var range = document.createRange();
          range.selectNodeContents(code);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          reset('Press Ctrl+C');
        } catch (e) {
          reset('Select + copy');
        }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { reset('Copied'); }, fallback);
      } else {
        fallback();
      }
    });
  });
})();
