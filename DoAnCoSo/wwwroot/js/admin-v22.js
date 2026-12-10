// FASHION STORE — Admin Core Utilities

let sbSuppressHoverUntilLeave = false;

function toggleSidebarMode() {
  if (window.innerWidth < 992) {
    closeMobileSidebar();
    return;
  }
  const sb = document.getElementById('v22Sidebar');
  if (!sb) return;
  const isPill = sb.classList.contains('pill-mode');
  if (isPill) {
    // Pin / Lock open
    sb.classList.remove('pill-mode', 'collapsed', 'pill-sidebar', 'hover-expanded');
    sbSuppressHoverUntilLeave = false;
    localStorage.setItem('v22_sidebar_mode', 'expanded');
  } else {
    // Collapse to Pill Mode; suppress immediate re-expand while pointer is inside
    sb.classList.add('pill-mode');
    sb.classList.remove('hover-expanded');
    sbSuppressHoverUntilLeave = true;
    localStorage.setItem('v22_sidebar_mode', 'pill');
  }
}

function openMobileSidebar() {
  const sb = document.getElementById('v22Sidebar');
  const backdrop = document.getElementById('v22SidebarBackdrop');
  const btn = document.getElementById('v22MobileMenuBtn');
  if (!sb) return;
  sb.classList.add('is-mobile-open');
  if (backdrop) backdrop.classList.add('is-visible');
  if (btn) btn.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}

function closeMobileSidebar() {
  const sb = document.getElementById('v22Sidebar');
  const backdrop = document.getElementById('v22SidebarBackdrop');
  const btn = document.getElementById('v22MobileMenuBtn');
  if (sb) sb.classList.remove('is-mobile-open');
  if (backdrop) backdrop.classList.remove('is-visible');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}

function setSidebarGroupOpen(groupEl, isOpen) {
  if (!groupEl) return;
  groupEl.classList.toggle('is-open', isOpen);
  const trigger = groupEl.querySelector('.sb-acc-trigger');
  if (trigger) {
    trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  }
}

function syncToggleAllButton() {
  const btn = document.getElementById('sbToggleAllBtn');
  const groups = Array.from(document.querySelectorAll('#v22Sidebar .sb-accordion'));
  if (!btn || groups.length === 0) return;
  const allOpen = groups.every(g => g.classList.contains('is-open'));
  btn.textContent = allOpen ? 'Thu gọn' : 'Mở hết';
  btn.setAttribute('aria-pressed', allOpen ? 'true' : 'false');
}

function toggleAllSidebarGroups() {
  const groups = Array.from(document.querySelectorAll('#v22Sidebar .sb-accordion'));
  if (groups.length === 0) return;
  const allOpen = groups.every(g => g.classList.contains('is-open'));
  const targetOpen = !allOpen;
  groups.forEach(g => setSidebarGroupOpen(g, targetOpen));
  localStorage.setItem('v22_sb_expand_all', targetOpen ? '1' : '0');
  syncToggleAllButton();
}

function initSidebarAccordion() {
  const sb = document.getElementById('v22Sidebar');
  if (!sb) return;
  const groups = Array.from(sb.querySelectorAll('.sb-accordion'));
  if (groups.length === 0) return;

  if (localStorage.getItem('v22_sb_expand_all') === '1') {
    groups.forEach(g => setSidebarGroupOpen(g, true));
  }

  groups.forEach(groupEl => {
    const trigger = groupEl.querySelector('.sb-acc-trigger');
    if (!trigger) return;

    trigger.addEventListener('click', function () {
      // On desktop collapsed rail without hover-expand (e.g. touch), pin open first
      if (window.innerWidth >= 992 && sb.classList.contains('pill-mode') && !sb.classList.contains('hover-expanded')) {
        pinSidebarExpanded();
        groups.forEach(other => setSidebarGroupOpen(other, other === groupEl));
        localStorage.setItem('v22_sb_expand_all', '0');
        syncToggleAllButton();
        return;
      }

      const willOpen = !groupEl.classList.contains('is-open');
      const expandAllMode = localStorage.getItem('v22_sb_expand_all') === '1';

      if (willOpen && !expandAllMode) {
        groups.forEach(other => {
          if (other !== groupEl) {
            setSidebarGroupOpen(other, false);
          }
        });
      }

      setSidebarGroupOpen(groupEl, willOpen);
      if (!willOpen && expandAllMode) {
        localStorage.setItem('v22_sb_expand_all', '0');
      }
      syncToggleAllButton();
    });
  });

  // Close mobile drawer after picking a link
  sb.querySelectorAll('a[href]').forEach(link => {
    link.addEventListener('click', function () {
      if (window.innerWidth < 992) {
        closeMobileSidebar();
      }
    });
  });

  window.addEventListener('resize', function () {
    if (window.innerWidth >= 992 && sb.classList.contains('is-mobile-open')) {
      closeMobileSidebar();
    }
  });

  syncToggleAllButton();
}

function closeQuickCreateMenu() {
  const wrap = document.getElementById('v22QuickCreateWrap');
  const btn = document.getElementById('v22QuickCreateBtn');
  if (wrap) wrap.classList.remove('is-open');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function initQuickCreateMenu() {
  const wrap = document.getElementById('v22QuickCreateWrap');
  const btn = document.getElementById('v22QuickCreateBtn');
  if (!wrap || !btn) return;

  btn.addEventListener('click', function (e) {
    e.stopPropagation();
    const isOpen = wrap.classList.toggle('is-open');
    btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen) {
      const searchDropdown = document.getElementById('adminGlobalSearchDropdown');
      const searchInput = document.getElementById('adminGlobalSearchInput');
      if (searchDropdown) searchDropdown.classList.remove('is-open');
      if (searchInput) searchInput.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('click', function (e) {
    if (!wrap.contains(e.target)) {
      closeQuickCreateMenu();
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (wrap.classList.contains('is-open')) {
        closeQuickCreateMenu();
        btn.focus();
      }
      const sb = document.getElementById('v22Sidebar');
      if (sb && sb.classList.contains('is-mobile-open')) {
        closeMobileSidebar();
      }
    }
  });
}

function initTopbarScrollState() {
  const topbar = document.getElementById('v22Topbar');
  const workspace = document.getElementById('v22WorkspaceCol');
  if (!topbar) return;

  function update() {
    const scrollY = window.innerWidth >= 992 && workspace
      ? workspace.scrollTop
      : window.scrollY;
    topbar.classList.toggle('is-scrolled', scrollY > 8);
  }

  if (workspace) {
    workspace.addEventListener('scroll', update, { passive: true });
  }
  window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update, { passive: true });
  update();
}

function pinSidebarExpanded() {
  const sb = document.getElementById('v22Sidebar');
  if (!sb) return;
  sb.classList.remove('pill-mode', 'collapsed', 'pill-sidebar', 'hover-expanded');
  sbSuppressHoverUntilLeave = false;
  localStorage.setItem('v22_sidebar_mode', 'expanded');
}

let v22ToastTimer;
function showToast(msg) {
  let toast = document.getElementById('v22Toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'v22Toast';
    toast.innerHTML = '<span class="toast-icon">✓</span> <span id="v22ToastMsg"></span>';
    document.body.appendChild(toast);
  }
  const txt = document.getElementById('v22ToastMsg');
  if (txt) txt.textContent = msg;
  toast.classList.add('show');
  clearTimeout(v22ToastTimer);
  v22ToastTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, 2800);
}

function toggleKeyVisibility(inputId) {
  const el = document.getElementById(inputId);
  if (el) {
    el.type = el.type === 'password' ? 'text' : 'password';
  }
}

function copyKeyField(inputId, label) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const prev = el.type;
  el.type = 'text';
  el.select();
  try {
    navigator.clipboard.writeText(el.value).then(() => {
      showToast(`Đã sao chép ${label || 'khóa'} vào Clipboard!`);
    }).catch(() => {
      document.execCommand('copy');
      showToast(`Đã sao chép ${label || 'khóa'} vào Clipboard!`);
    });
  } catch (e) {
    document.execCommand('copy');
    showToast(`Đã sao chép ${label || 'khóa'} vào Clipboard!`);
  }
  el.type = prev;
}

function animateCountUp() {
  document.querySelectorAll('.count-up').forEach(el => {
    const rawVal = el.getAttribute('data-val');
    if (!rawVal) return;
    const target = parseInt(rawVal.replace(/[^\d]/g, ''), 10) || 0;
    let cur = 0;
    const inc = Math.max(1, Math.ceil(target / 24));
    const timer = setInterval(() => {
      cur += inc;
      if (cur >= target) {
        cur = target;
        clearInterval(timer);
      }
      el.textContent = cur.toLocaleString('vi-VN');
    }, 18);
  });
}

function setProductDisplayMode(mode) {
  const bento = document.getElementById('productsBentoContainer');
  const tbl = document.getElementById('productsTableContainer');
  const btnBento = document.getElementById('prodModeBento');
  const btnTbl = document.getElementById('prodModeTable');

  if (bento && tbl) {
    bento.style.display = mode === 'bento' ? '' : 'none';
    tbl.style.display = mode === 'table' ? 'block' : 'none';
  }

  if (btnBento && btnTbl) {
    if (mode === 'bento') {
      btnBento.classList.add('active');
      btnTbl.classList.remove('active');
    } else {
      btnTbl.classList.add('active');
      btnBento.classList.remove('active');
    }
  }

  localStorage.setItem('v22_product_display_mode', mode);
}

function toggleOrderViewMode(mode) {
  const tbl = document.getElementById('ordersTableView');
  const kanban = document.getElementById('ordersKanbanView');
  const btnTbl = document.getElementById('ordViewTableBtn');
  const btnKanban = document.getElementById('ordViewKanbanBtn');

  if (tbl && kanban) {
    tbl.style.display = mode === 'table' ? 'block' : 'none';
    kanban.style.display = mode === 'kanban' ? '' : 'none';
  }

  if (btnTbl && btnKanban) {
    if (mode === 'table') {
      btnTbl.classList.add('active');
      btnKanban.classList.remove('active');
    } else {
      btnKanban.classList.add('active');
      btnTbl.classList.remove('active');
    }
  }

  localStorage.setItem('v22_order_view_mode', mode);
}

function normalizeSearchText(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

function escapeSearchHtml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function initAdminGlobalSearch() {
  const form = document.getElementById('adminGlobalSearchForm');
  const input = document.getElementById('adminGlobalSearchInput');
  const clearBtn = document.getElementById('adminGlobalSearchClear');
  const dropdown = document.getElementById('adminGlobalSearchDropdown');
  if (!form || !input || !dropdown) return;

  const adminSections = [
    {
      title: 'Bảng điều khiển & Thống kê',
      sub: 'Tổng quan doanh thu, KPI & AI VTON',
      icon: 'bi-grid-1x2-fill',
      url: '/Home/Dashboard',
      keywords: ['tong quan', 'dashboard', 'thong ke', 'doanh thu', 'bieu do', 'bao cao']
    },
    {
      title: 'Quản lý đơn hàng',
      sub: 'Theo dõi đơn ORD-, thanh toán COD & SePay',
      icon: 'bi-bag-check-fill',
      url: '/DonHangs',
      keywords: ['don', 'don hang', 'ord', 'thanh toan', 'van chuyen', 'cod', 'sepay']
    },
    {
      title: 'Danh sách sản phẩm',
      sub: 'Mã SP (#252), giá bán & hình ảnh',
      icon: 'bi-tags-fill',
      url: '/SanPhams',
      keywords: ['san pham', '#', 'ao', 'quan', 'giay', 'polo', 'blazer', 'so mi', 'vest']
    },
    {
      title: 'Biến thể SKU',
      sub: 'Màu sắc, kích cỡ & texture thử đồ 3D',
      icon: 'bi-palette2',
      url: '/BienTheSanPhams',
      keywords: ['bien the', 'sku', 'size', 'mau sac', 'texture', '3d']
    },
    {
      title: 'Danh mục loại SP',
      sub: 'Phân loại danh mục thời trang',
      icon: 'bi-folder2-open',
      url: '/LoaiSanPhams',
      keywords: ['danh muc', 'loai', 'phan loai', 'category']
    },
    {
      title: 'Quản lý kho hàng',
      sub: 'Nhập lô hàng & kiểm soát tồn kho',
      icon: 'bi-boxes',
      url: '/KhoHangs',
      keywords: ['kho', 'kho hang', 'ton kho', 'nhap kho', 'inventory']
    },
    {
      title: 'Hồ sơ khách hàng',
      sub: 'Quản lý người dùng & lịch sử mua sắm',
      icon: 'bi-people-fill',
      url: '/NguoiDungs',
      keywords: ['user', 'khach', 'khach hang', 'nguoi dung', 'ho so']
    },
    {
      title: 'Tài khoản & Phân quyền',
      sub: 'Vai trò quản trị & trạng thái khóa/mở',
      icon: 'bi-shield-lock-fill',
      url: '/TaiKhoans',
      keywords: ['tai khoan', 'phan quyen', 'role', 'admin', 'quyen']
    },
    {
      title: 'Khuyến mãi & Quà tặng',
      sub: 'Mã voucher VIP15, giảm giá & quà kèm',
      icon: 'bi-ticket-perforated-fill',
      url: '/KhuyenMais',
      keywords: ['khuyen mai', 'voucher', 'tiep thi', 'ma giam', 'qua tang']
    },
    {
      title: 'Giải cứu giỏ hàng',
      sub: 'Email nhắc giỏ hàng bỏ quên & voucher',
      icon: 'bi-cart-x-fill',
      url: '/Marketing/AbandonedCarts',
      keywords: ['gio hang', 'giai cuu', 'abandoned', 'email', 'recover']
    },
    {
      title: 'Chính sách VIP 11 bậc',
      sub: 'Chiết khấu & đặc quyền theo hạng thành viên',
      icon: 'bi-award-fill',
      url: '/Vip',
      keywords: ['vip', 'hang', 'bac', 'chinh sach', 'chiet khau']
    },
    {
      title: 'Điểm thưởng & Giới thiệu',
      sub: 'Chương trình Loyalty tích điểm đổi quà',
      icon: 'bi-coin',
      url: '/Marketing/LoyaltyProgram',
      keywords: ['loyalty', 'diem', 'diem thuong', 'gioi thieu', 'referral']
    },
    {
      title: 'Đánh giá & Gemini AI',
      sub: 'Duyệt nhận xét & phân tích cảm xúc AI',
      icon: 'bi-chat-square-heart-fill',
      url: '/DanhGias',
      keywords: ['danh gia', 'review', 'sao', 'binh luan', 'ai']
    },
    {
      title: 'Bộ sưu tập Lookbook',
      sub: 'Ảnh mẫu & studio ghim tọa độ sản phẩm',
      icon: 'bi-images',
      url: '/BoSuuTaps',
      keywords: ['lookbook', 'cms', 'noi dung', 'bo suu tap', 'ghim']
    },
    {
      title: 'Bài viết & Tin tức',
      sub: 'Quản lý bài tạp chí & blog thời trang',
      icon: 'bi-newspaper',
      url: '/BaiViets',
      keywords: ['bai viet', 'tin tuc', 'blog', 'noi dung', 'cms']
    },
    {
      title: 'Trang Giới thiệu',
      sub: 'Biên tập câu chuyện thương hiệu',
      icon: 'bi-building',
      url: '/CauHinhs/GioiThieu',
      keywords: ['gioi thieu', 'about', 'thuong hieu', 'cms']
    },
    {
      title: 'Tích hợp AI & API Keys',
      sub: 'Cấu hình Gemini, Decart VTON & Zalo CSKH',
      icon: 'bi-key-fill',
      url: '/CauHinhs',
      keywords: ['api', 'cau hinh', 'cai dat', 'gemini', 'decart', 'key', 'zalo']
    },
    {
      title: 'Nhật ký kiểm soát (Audit Log)',
      sub: 'Theo dõi lịch sử thao tác & bảo mật',
      icon: 'bi-shield-check',
      url: '/AuditLogs',
      keywords: ['audit', 'log', 'nhat ky', 'bao mat', 'lich su']
    }
  ];

  const quickShortcuts = [
    {
      title: 'Quản lý đơn hàng',
      sub: 'Kiểm tra & duyệt đơn chờ xác nhận',
      icon: 'bi-bag-check-fill',
      url: '/DonHangs',
      accent: false
    },
    {
      title: '+ Thêm sản phẩm mới',
      sub: 'Tạo nhanh mã sản phẩm & ảnh',
      icon: 'bi-plus-circle-fill',
      url: '/SanPhams/Create',
      accent: true
    },
    {
      title: 'Quản lý kho hàng',
      sub: 'Xem & nhập số lượng tồn kho SKU',
      icon: 'bi-boxes',
      url: '/KhoHangs',
      accent: false
    },
    {
      title: '+ Tạo mã khuyến mãi / Quà',
      sub: 'Thêm voucher giảm giá mới',
      icon: 'bi-ticket-perforated-fill',
      url: '/KhuyenMais/Create',
      accent: true
    },
    {
      title: 'Bộ sưu tập Lookbook',
      sub: 'Ghim sản phẩm trên ảnh mẫu',
      icon: 'bi-images',
      url: '/BoSuuTaps',
      accent: false
    },
    {
      title: 'AI, API Keys & Audit Log',
      sub: 'Cài đặt hệ thống & bảo mật',
      icon: 'bi-sliders2',
      url: '/CauHinhs',
      accent: false
    }
  ];

  let activeIndex = -1;

  function updateClearVisibility() {
    if (!clearBtn) return;
    clearBtn.classList.toggle('is-visible', input.value.length > 0);
  }

  function closeDropdown() {
    dropdown.classList.remove('is-open');
    dropdown.innerHTML = '';
    input.setAttribute('aria-expanded', 'false');
    activeIndex = -1;
  }

  function getOptionNodes() {
    return Array.from(dropdown.querySelectorAll('.v22-search-option'));
  }

  function setActiveOption(idx) {
    const items = getOptionNodes();
    items.forEach((el, i) => {
      el.classList.toggle('is-active', i === idx);
    });
    activeIndex = idx;
    if (idx >= 0 && items[idx]) {
      items[idx].scrollIntoView({ block: 'nearest' });
    }
  }

  function getMatchedSections(rawQuery) {
    const qNorm = normalizeSearchText(rawQuery.trim());
    if (!qNorm) return [];
    return adminSections.filter(sec => {
      const titleNorm = normalizeSearchText(sec.title);
      const subNorm = normalizeSearchText(sec.sub);
      if (titleNorm.includes(qNorm) || subNorm.includes(qNorm)) return true;
      return sec.keywords.some(kw => kw.includes(qNorm) || qNorm.includes(kw));
    });
  }

  function resolveSmartRoute(rawQuery) {
    const raw = (rawQuery || '').trim();
    if (!raw) return '/SanPhams';

    const lower = raw.toLowerCase();
    const norm = normalizeSearchText(raw);

    // 1. Direct exact/clear module navigation for new sidebar routes
    if (norm === 'kho' || norm === 'kho hang' || norm === 'ton kho') return '/KhoHangs';
    if (norm === 'bien the' || norm === 'sku') return '/BienTheSanPhams';
    if (norm === 'bai viet' || norm === 'tin tuc' || norm === 'blog') return '/BaiViets';
    if (norm === 'audit' || norm === 'audit log' || norm === 'nhat ky') return '/AuditLogs';
    if (norm === 'vip') return '/Vip';
    if (norm === 'loyalty' || norm === 'diem thuong') return '/Marketing/LoyaltyProgram';
    if (norm === 'danh gia' || norm === 'review') return '/DanhGias';

    // 2. Order pattern: ORD-... or contains "đơn"
    if (lower.startsWith('ord-') || /\bdon\b/.test(norm) || norm.includes('don hang')) {
      if (norm === 'don' || norm === 'don hang') return '/DonHangs';
      return `/DonHangs?searchString=${encodeURIComponent(raw)}`;
    }

    // 3. VIP / Promotion code pattern (e.g. VIP15)
    if (lower.includes('vip')) {
      return `/KhuyenMais?tuKhoa=${encodeURIComponent(raw)}`;
    }

    // 4. Product / SKU / Apparel keywords (word-safe so "bai viet" doesn't match "vi")
    const productKeywords = [
      'ao', 'quan', 'giay', 'polo', 'blazer', 'so mi', 'vest',
      'khoac', 'jean', 'jeans', 'kaki', 'vi', 'that lung', 'ca vat',
      'tat', 'san pham'
    ];
    if (raw.startsWith('#') || productKeywords.some(kw => new RegExp(`(^|\\s)${kw}(\\s|$)`).test(norm))) {
      if (norm === 'san pham') return '/SanPhams';
      return `/SanPhams?searchString=${encodeURIComponent(raw)}`;
    }

    // 5. Matched admin section if clear module lookup
    const matched = getMatchedSections(raw);
    if (matched.length > 0) {
      if (matched[0].url === '/NguoiDungs' && norm !== 'user' && norm !== 'khach' && norm !== 'khach hang' && norm !== 'nguoi dung') {
        return `/NguoiDungs?searchString=${encodeURIComponent(raw)}`;
      }
      return matched[0].url;
    }

    // Fallback: filter Products & SKU
    return `/SanPhams?searchString=${encodeURIComponent(raw)}`;
  }

  function renderQuickShortcuts() {
    closeQuickCreateMenu();
    let html = '<div class="v22-search-group-title">Truy cập &amp; thao tác nhanh</div>';
    quickShortcuts.forEach(item => {
      html += `
        <a href="${item.url}" class="v22-search-option" role="option">
          <span class="v22-search-opt-left">
            <span class="v22-search-opt-icon ${item.accent ? 'is-accent' : ''}"><i class="bi ${item.icon}"></i></span>
            <span class="min-w-0 d-flex flex-column">
              <span class="v22-search-opt-title">${escapeSearchHtml(item.title)}</span>
              <span class="v22-search-opt-sub">${escapeSearchHtml(item.sub)}</span>
            </span>
          </span>
          <span class="v22-search-opt-enter">Mở ↵</span>
        </a>`;
    });
    dropdown.innerHTML = html;
    dropdown.classList.add('is-open');
    input.setAttribute('aria-expanded', 'true');
    activeIndex = -1;
  }

  function renderDropdown(rawQuery) {
    const raw = (rawQuery || '').trim();
    if (!raw) {
      renderQuickShortcuts();
      return;
    }

    closeQuickCreateMenu();
    const safeKeyword = escapeSearchHtml(raw);
    const encoded = encodeURIComponent(raw);
    const matched = getMatchedSections(raw).slice(0, 6);

    let html = '';

    if (matched.length > 0) {
      html += '<div class="v22-search-group-title">Phân trang quản trị</div>';
      matched.forEach(sec => {
        html += `
          <a href="${sec.url}" class="v22-search-option" role="option">
            <span class="v22-search-opt-left">
              <span class="v22-search-opt-icon"><i class="bi ${sec.icon}"></i></span>
              <span class="min-w-0 d-flex flex-column">
                <span class="v22-search-opt-title">${escapeSearchHtml(sec.title)}</span>
                <span class="v22-search-opt-sub">${escapeSearchHtml(sec.sub)}</span>
              </span>
            </span>
            <span class="v22-search-opt-enter">Mở ↵</span>
          </a>`;
      });
      html += '<div class="v22-search-divider"></div>';
    }

    const vipShortcutUrl = raw.toLowerCase() === 'vip'
      ? '/KhuyenMais'
      : `/NguoiDungs?searchString=${encoded}`;

    html += '<div class="v22-search-group-title">Tìm kiếm trực tiếp</div>';
    html += `
      <a href="/SanPhams?searchString=${encoded}" class="v22-search-option" role="option">
        <span class="v22-search-opt-left">
          <span class="v22-search-opt-icon"><i class="bi bi-box-seam"></i></span>
          <span class="v22-search-opt-title">Tìm sản phẩm / SKU chứa: <strong>${safeKeyword}</strong></span>
        </span>
        <span class="v22-search-opt-enter">↵</span>
      </a>
      <a href="/DonHangs?searchString=${encoded}" class="v22-search-option" role="option">
        <span class="v22-search-opt-left">
          <span class="v22-search-opt-icon"><i class="bi bi-receipt"></i></span>
          <span class="v22-search-opt-title">Tìm mã đơn hàng: <strong>${safeKeyword}</strong></span>
        </span>
        <span class="v22-search-opt-enter">↵</span>
      </a>
      <a href="${vipShortcutUrl}" class="v22-search-option" role="option">
        <span class="v22-search-opt-left">
          <span class="v22-search-opt-icon is-accent"><i class="bi bi-person-badge"></i></span>
          <span class="v22-search-opt-title">Tìm khách hàng / VIP: <strong>${safeKeyword}</strong></span>
        </span>
        <span class="v22-search-opt-enter">↵</span>
      </a>`;

    dropdown.innerHTML = html;
    dropdown.classList.add('is-open');
    input.setAttribute('aria-expanded', 'true');
    activeIndex = -1;
  }

  input.addEventListener('input', function () {
    updateClearVisibility();
    renderDropdown(input.value);
  });

  input.addEventListener('focus', function () {
    updateClearVisibility();
    renderDropdown(input.value);
  });

  input.addEventListener('keydown', function (e) {
    const items = getOptionNodes();

    if (e.key === 'ArrowDown') {
      if (!dropdown.classList.contains('is-open')) {
        renderDropdown(input.value);
      }
      const nextItems = getOptionNodes();
      if (nextItems.length > 0) {
        e.preventDefault();
        const nextIdx = activeIndex < nextItems.length - 1 ? activeIndex + 1 : 0;
        setActiveOption(nextIdx);
      }
    } else if (e.key === 'ArrowUp') {
      if (items.length > 0) {
        e.preventDefault();
        const prevIdx = activeIndex > 0 ? activeIndex - 1 : items.length - 1;
        setActiveOption(prevIdx);
      }
    } else if (e.key === 'Enter') {
      if (activeIndex >= 0 && items[activeIndex]) {
        e.preventDefault();
        window.location.href = items[activeIndex].getAttribute('href');
        return;
      }
      // Smart Routing when pressing Enter
      e.preventDefault();
      window.location.href = resolveSmartRoute(input.value);
    } else if (e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown();
      input.blur();
    }
  });

  input.addEventListener('blur', function () {
    // Allow click on dropdown options before closing on blur (Tab away / Escape)
    setTimeout(function () {
      if (!form.contains(document.activeElement)) {
        closeDropdown();
      }
    }, 150);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    const items = getOptionNodes();
    if (activeIndex >= 0 && items[activeIndex]) {
      window.location.href = items[activeIndex].getAttribute('href');
    } else {
      window.location.href = resolveSmartRoute(input.value);
    }
  });

  if (clearBtn) {
    clearBtn.addEventListener('mousedown', function (e) {
      e.preventDefault();
    });
    clearBtn.addEventListener('click', function () {
      input.value = '';
      updateClearVisibility();
      renderQuickShortcuts();
      input.focus();
    });
  }

  document.addEventListener('click', function (e) {
    if (!form.contains(e.target)) {
      closeDropdown();
    }
  });

  // Global Shortcuts: Ctrl/Cmd + K to focus & select; Esc to close & blur
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
      input.select();
      renderDropdown(input.value);
    } else if ((e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape') && (document.activeElement === input || dropdown.classList.contains('is-open'))) {
      closeDropdown();
      if (document.activeElement === input) {
        input.blur();
      }
    }
  }, true);

  // Sync URL ?searchString=... to local page #searchInput filters (e.g. SanPhams, DonHangs, NguoiDungs)
  const urlParams = new URLSearchParams(window.location.search);
  const queryParam = urlParams.get('searchString');
  if (queryParam) {
    input.value = queryParam;
    updateClearVisibility();
    const localSearch = document.getElementById('searchInput');
    if (localSearch) {
      localSearch.value = queryParam;
      setTimeout(function () {
        localSearch.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
      }, 0);
    }
  }
}

document.addEventListener('DOMContentLoaded', function () {
  // Restore sidebar mode & setup Hover-Expand + Ctrl/Cmd+B shortcut
  const sb = document.getElementById('v22Sidebar');
  const savedSb = localStorage.getItem('v22_sidebar_mode');
  if (savedSb === 'pill' && sb) {
    sb.classList.add('pill-mode');
  }

  if (sb) {
    sb.addEventListener('mouseenter', function () {
      if (sbSuppressHoverUntilLeave) return;
      if (sb.classList.contains('pill-mode') && window.innerWidth >= 992) {
        sb.classList.add('hover-expanded');
      }
    });

    sb.addEventListener('mouseleave', function () {
      sbSuppressHoverUntilLeave = false;
      sb.classList.remove('hover-expanded');
    });
  }

  // Initialize Collapsible Sidebar Accordion, Quick Create Menu & Sticky Topbar
  initSidebarAccordion();
  initQuickCreateMenu();
  initTopbarScrollState();

  // Initialize Global Quick Search Bar
  initAdminGlobalSearch();

  // Keyboard shortcut: Ctrl+B / Cmd+B to pin or collapse sidebar
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleSidebarMode();
    }
  });

  // Restore product display mode if on products page
  const savedProdMode = localStorage.getItem('v22_product_display_mode');
  if (savedProdMode) {
    setProductDisplayMode(savedProdMode);
  }

  // Restore order view mode if on orders page
  const savedOrdMode = localStorage.getItem('v22_order_view_mode');
  if (savedOrdMode) {
    toggleOrderViewMode(savedOrdMode);
  }

  // Animate counters
  animateCountUp();
});
