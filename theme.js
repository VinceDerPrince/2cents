document.getElementById('theme').addEventListener('click', function () {
  var light = document.documentElement.classList.toggle('light');
  localStorage.setItem('theme', light ? 'light' : 'dark');
});
