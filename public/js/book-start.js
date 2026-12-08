// /book: the blank journey picker. Once departure, date and destination are chosen it opens
// that coach's booking form with the stops filled in. Without JavaScript the form submits.
(function () {
  var form = document.getElementById('journey-start');
  if (!form || !window.CTJourney) return;
  var go = form.querySelector('.jp-submit');
  go.hidden = true;
  window.CTJourney.mount(form, {
    trips: JSON.parse(form.dataset.trips || '[]'),
    onChange: function (s) {
      if (s.complete) location.href = '/trips/' + encodeURIComponent(s.code) + '?from=' + encodeURIComponent(s.from) + '&to=' + encodeURIComponent(s.to);
    },
  });
})();
