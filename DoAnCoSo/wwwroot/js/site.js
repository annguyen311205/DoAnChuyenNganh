// FASHION STORE — Storefront interactive helpers

(function () {
    'use strict';

    function fallbackCopy(text) {
        try {
            var textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.setAttribute('readonly', '');
            textarea.style.position = 'fixed';
            textarea.style.top = '-9999px';
            textarea.style.left = '-9999px';
            document.body.appendChild(textarea);
            textarea.focus();
            textarea.select();
            var copied = document.execCommand('copy');
            document.body.removeChild(textarea);
            return copied;
        } catch (err) {
            return false;
        }
    }

    function copyTextToClipboard(text) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
            return navigator.clipboard.writeText(text).then(function () {
                return true;
            }).catch(function () {
                return fallbackCopy(text);
            });
        }
        return Promise.resolve(fallbackCopy(text));
    }

    document.addEventListener('click', function (event) {
        var item = event.target.closest ? event.target.closest('.fs-hub-item--copy') : null;
        if (!item) return;

        var code = (item.getAttribute('data-promo-code') || '').trim();
        if (!code) return;

        event.preventDefault();
        var alreadySaved = item.classList.contains('is-saved');

        copyTextToClipboard(code).then(function (ok) {
            if (!ok) {
                if (typeof window.showCartToast === 'function') {
                    window.showCartToast('Không thể sao chép tự động. Vui lòng nhập mã: ' + code, false);
                }
                return;
            }

            item.classList.add('is-saved');
            item.setAttribute('aria-pressed', 'true');
            var pill = item.querySelector('.fs-hub-pill');
            if (pill) {
                pill.textContent = 'Đã lưu';
            }

            if (typeof window.showCartToast === 'function') {
                var msg = alreadySaved
                    ? 'Đã sao chép lại mã ' + code + '!'
                    : 'Đã lưu mã ' + code + ' vào bộ nhớ tạm!';
                window.showCartToast(msg, true);
            }
        });
    });
})();
