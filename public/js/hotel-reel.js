// Photo reels on the hotels page: swipe or use the arrows, with dots showing which photo is on screen.
(function () {
  var reels = document.querySelectorAll('[data-reel]');
  Array.prototype.forEach.call(reels, function (reel) {
    var track = reel.querySelector('.reel-track');
    var slides = track.children;
    var prev = reel.querySelector('.reel-prev'), next = reel.querySelector('.reel-next');
    var dotsBox = reel.querySelector('.reel-dots');
    for (var i = 0; i < slides.length; i++) dotsBox.appendChild(document.createElement('span'));
    var dots = dotsBox.children;
    function current() { return Math.round(track.scrollLeft / track.clientWidth); }
    function update() {
      var n = current();
      for (var i = 0; i < dots.length; i++) dots[i].className = i === n ? 'on' : '';
      prev.disabled = n <= 0;
      next.disabled = n >= slides.length - 1;
    }
    function go(step) { track.scrollTo({ left: (current() + step) * track.clientWidth }); }
    prev.addEventListener('click', function () { go(-1); });
    next.addEventListener('click', function () { go(1); });
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    });
    track.addEventListener('scroll', function () { window.requestAnimationFrame(update); });
    window.addEventListener('resize', update);
    update();
  });
})();
