# Self Hosting Notes

A small static blog, hand-written in HTML and served by GitHub Pages. No build step.

## Structure

```
index.html        post list
about.html        about page
posts/*.html      one file per post
css/style.css     all styling (light + dark)
.nojekyll         tells Pages to skip Jekyll processing
```

## Publishing

1. Push this branch to GitHub.
2. Go to **Settings -> Pages -> Build and deployment**.
3. Choose **Deploy from a branch**, pick the branch and `/ (root)`, then save.

The site appears at `https://nathanlukito.github.io/SelfHosting/` after a minute or two.

## Adding a post

1. Copy any file in `posts/` and edit the heading, date, and body.
2. Add a matching `<li>` to the post list in `index.html`.
3. Commit and push.

All links are relative, so the site works from a project subpath (`/SelfHosting/`),
from a user site, and from a custom domain without changes.
