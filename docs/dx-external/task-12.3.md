# Task for the participant (Sprint 12.3 session)

Create an app with create-luxel (see `guide/getting-started.md`) and keep its login. Then do these three
parts in order. Use only the guide and the packages you were given.

## Part 1 — write a screen

Add a screen **Orders** (id `orders`) for signed-in users:

1. A form to add an order: Customer (required, 2–60 characters), Quantity (an integer from 1 to 500) and Unit
   price (money, for example "12.50", greater than 0). The server validates everything; an error appears next
   to the form; on success the form clears and a message says "Order for <customer> added.".
2. Below it, a table of orders with the columns Customer, Quantity, Unit price and Total (quantity × unit
   price, computed on the server), newest first, 5 per page with a pager, and a summary like
   "7 orders · page 1 of 2".

Keep the orders in server memory (the template shows how). `npm run build` must pass and the screen must work
in the browser.

## Part 2 — add a filter

Above the table, add a filter by customer: a text field and a "Filter" action. The table then shows only the
orders whose customer contains that text, the pager and the summary follow the filtered list, and the text
stays in the field after the page updates. An empty filter shows everything.

## Part 3 — test it

Write a test that runs without a browser (see the guide's page on testing a screen) and checks that:

- adding a valid order shows it in the table and shows the success message;
- an order with quantity 0 is refused with an error and adds no row;
- with the filter set, only the matching orders are listed and the summary counts only them.

`npm test` must pass.
