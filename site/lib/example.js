// Markup the web version’s “Example” button fills in, to show what the default options do

export const example = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Newsletter</title>
    <link rel="stylesheet" href=/default.css>
  </head>
  <body>
    <!-- Sign-up form -->
    <form action="/subscribe" method="get">
      <p>
        <label for="email">Email</label>
        <input type="email" id="email" name="email" class="" required="required">
      </p>
      <p>
        <button type="submit" disabled="disabled">Subscribe</button>
      </p>
      <p>One email a month, unsubscribe in 1&nbsp;click.</p>
    </form>
    <script type="text/javascript">
      // Enable the button once an email address is entered
      document.getElementById('email').addEventListener('input', function (event) {
        const button = document.querySelector('button');
        if (event.target.value.trim() === '') {
          button.disabled = true;
        } else {
          button.disabled = false;
        }
      });
    </script>
  </body>
</html>`;