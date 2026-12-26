import { checkpoint, signIn, test, verifiedAccount } from "./actors.ts";
import { personalProfileJourney } from "./personal-profile-journey.ts";
test(
  "personal catalogue stays private and can recommend a fifth agent",
  { tag: "@E2E-16" },
  async ({ actor }) => {
    const page = await actor();
    const account = await verifiedAccount(page);
    await signIn(page, account);
    await personalProfileJourney(page, checkpoint);
  },
);
