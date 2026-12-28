# The community library's server

`library-worker.js` is the whole server: one Cloudflare Worker and one small database (D1). The website works without it. The library page then shows only the starter models, and sharing says the library can't be reached.

## Setting it up (once, about 10 minutes, no tools to install)

Everything happens on [dash.cloudflare.com](https://dash.cloudflare.com), in the account that has viqcad.com.

1. **Make the database.** Storage & databases → D1 → **Create database**. Name it `viqcad-library`. Leave it empty: the Worker makes its own tables.
2. **Make the Worker.** Workers & Pages → **Create** → start from the "Hello World" Worker. Name it `viqcad-library` and deploy it.
3. **Put the code in.** Open that Worker → **Edit code**. Delete what's there, paste in all of `library-worker.js`, and deploy.
4. **Connect the database.** The Worker's **Bindings** → **Add** → D1 database. Variable name `DB` (exactly), database `viqcad-library`.
5. **Add your key.** The Worker's Settings → **Variables and Secrets** → **Add**. Type **Secret**, name `ADMIN_KEY`, value: a long password you make up, at least 24 characters. Keep it in your password manager. Anyone who has it can approve or delete models.
6. **Give it its address.** The Worker's Settings → **Domains & Routes** → **Add** → **Route**. Zone `viqcad.com`, route `viqcad.com/api/*`.

Check it: `https://viqcad.com/api/library` should show a short list, not the "There's nothing here" page.

Step 6 works beside the website because [a route runs before a custom domain](https://developers.cloudflare.com/workers/configuration/routing/routes/) on the same address. Names of menus can move around in Cloudflare's dashboard.

## Looking after it

Nothing people send is public until you approve it. Open `https://viqcad.com/review`, type your key, look at each model and choose **Put it in the library** or **Delete**. The key is forgotten when you close the page. Reported models show up there too.

## What it keeps

The model (part numbers and positions, colours, module names), its picture, the title, kind and note, a made-up nickname like "Silver Sprocket", and the date. No accounts, emails, IP addresses or real names. Links, email addresses and phone numbers are refused. Daily limits per person use a scrambled code that changes every day.

## Cost

It fits the free plan: [100,000 requests a day](https://developers.cloudflare.com/workers/platform/limits/), and [5 million rows read, 100,000 rows written a day and 5 GB in all](https://developers.cloudflare.com/d1/platform/pricing/) for databases. Past a daily limit the library stops until midnight UTC; the rest of the site keeps working.
