const path = window.location.pathname.replace(/\/+$/, '') || '/';
if (path === '/' || path === '/index.html') {
  window.location.replace('/landing.html' + window.location.search + window.location.hash);
} else if (['/%20a', '/ a'].includes(path)) {
  window.location.replace('/admin');
} else if (['/signin', '/signup'].includes(path)) {
  window.location.replace('/admin/login');
} else {
  void import('./main');
}
