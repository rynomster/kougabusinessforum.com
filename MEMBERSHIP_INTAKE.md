# 2027 Membership Intake

## Application and payment flow

The membership page sends application fields to `info@kougabusinessforum.com` through FormSubmit. Applicants then return to the page and choose a PayFast plan. KBF must confirm payment and review the proposed public listing before publishing it.

- Annual renewal stays at R1,200 for all of 2027.
- New annual members pay R1,200 in January. From February onward the new-member price is R100 per remaining membership month. The current month is included when payment is made before the 20th.
- Monthly membership remains R200 registration plus R100 per month through PayFast.
- An uploaded logo arrives as an email attachment for manual review.
- A public HTTPS PNG, JPG, or WebP logo URL can be downloaded automatically into a review pull request.
- The importer intentionally excludes applicant names, email addresses, and phone numbers from GitHub files. Only directory-consented business fields are prepared as proposals.

## One-time FormSubmit setup

1. Submit a FormSubmit-backed form once and confirm the activation email sent to `info@kougabusinessforum.com`. FormSubmit will not forward submissions until the recipient confirms the address.
2. Request the FormSubmit API key for that same mailbox using `GET https://formsubmit.co/api/get-apikey/info@kougabusinessforum.com`. FormSubmit emails the key to the mailbox.
3. Add the key to this GitHub repository as an Actions secret named `FORMSUBMIT_API_KEY`.
4. In repository Actions settings, allow workflows to create pull requests and grant the workflow write access to repository contents.
5. Run **Review 2027 Membership Applications** once from the Actions tab to confirm the API connection.

## Scheduled review pull request

The workflow checks FormSubmit once daily because the API archive retains submissions for 30 days. New submissions with `form_type=membership_2027` and directory consent become JSON proposals under `membership-intake/2027/proposals/`. When a public logo URL is provided, the image is downloaded into `membership-intake/2027/logos/`. The workflow opens or updates one review PR. It does not edit `directory.json` or publish a listing.

Reviewers should check the business details, inspect the logo, and confirm payment with KBF before promoting a proposal to the public directory. Applications that only include an uploaded attachment are marked for manual logo review because FormSubmit's submissions API does not expose uploaded files.

Logo URLs must be direct public HTTPS links to PNG, JPG, or WebP files, must not redirect, and must return an image no larger than 5 MB. This is a limitation of the automated import; applicants can still upload a logo file for KBF to review by email.

## Contact form

The contact form sends its named fields to the same KBF mailbox using FormSubmit's AJAX endpoint, preserving the on-page success and error messages. If JavaScript is unavailable, the standard FormSubmit form endpoint remains as a fallback.
