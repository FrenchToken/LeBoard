---
name: publish-artifact
description: Publish a requested explanation or learning page in the Board's Artifacts section.
---

# Publish a page

Write wiki entries and course notes as native documents with board_document; update one section at a time with the revision you read.
Use board_publish_artifact only for a one-off interactive figure page or a decision mock-up, with a local HTML bundle and one supported reason.
A page explains requested material, a supplied source, a contextual question, or a course.
Keep status updates in the ticket. Keep small questions in their cards.
To let a decision card's options switch a linked page live: tag each part's region `data-mb-step=<part>`, implement `window.masterBoard.apply`, and give every option `preview: {choice: 'part=option'}`.
Use local assets. Do not include credentials, unrelated private material, or remote trackers.
Verify the returned artifact URL before linking it. A failed call is not publication.
