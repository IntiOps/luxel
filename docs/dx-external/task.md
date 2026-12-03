# Task for the participant

Create an app with create-luxel (see `guide/getting-started.md`), keep its login, and add one view:

**Orders** (view id `orders`), for signed-in users:

1. A form to add an order: Customer (required, 2–60 characters), Quantity (an integer from 1 to
   500) and Unit price (money, e.g. "12.50", greater than 0). The server validates everything; an
   error appears next to the form; on success the form clears and a message says
   "Order for <customer> added.".
2. Below it, a table of orders with columns Customer, Quantity, Unit price and Total (quantity ×
   unit price, computed on the server), newest first, 5 per page with a pager, and a summary like
   "7 orders · page 1 of 2". Each row has a "Remove" action.

Keep orders in server memory (the template shows how). When you are done, `npm run build` must pass
and the view must work in the browser. If you have time, add an end-to-end test like the one in
`tests/app.spec.mjs`.
