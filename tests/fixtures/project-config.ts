import { setBoardSettings, type BoardProject } from '../../shared/board-settings';

export const syntheticProjects: BoardProject[] = [
  {
    "id": "atlas",
    "label": "atlas",
    "canvasLabel": "Atlas",
    "shortLabel": "atlas",
    "paths": [],
    "pathPatterns": [
      "/(?:mono-atlas|atlas_app|atlas|acme-os|models-service|sample_agent_app)(?:/|$)|/worktrees/[^/]+/backend(?:/|$)"
    ],
    "repositories": [
      "acme/atlas_app",
      "synthetic/atlas_app",
      "example/atlas_app",
      "acme-ai/atlas_app"
    ],
    "repositoryPatterns": [
      "^acme/",
      "(?:^|/)[^/]*(?:atlas|acme|models|sample_agent)[^/]*$"
    ],
    "links": [
      {
        "pattern": "^atlas$|/atlas_app$"
      },
      {
        "pattern": "projects/4$|project-4$",
        "topics": [
          "harness"
        ]
      }
    ],
    "noteOwner": "atlas",
    "noteOwnerNames": {
      "en": "the atlas manager",
      "fr": "au responsable atlas"
    },
    "managerNames": [
      "atlas manager",
      "atlas-manager",
      "atlasmanager"
    ],
    "noteSpaces": [
      "harness"
    ],
    "canvasPathPatterns": [
      "(?:^|/)atlas-manager(?:/|$)|(?:^|/)mono-atlas(?:/|$)|(?:^|/)atlas(?:[-_](?:app|backend))?(?:/backend)?(?:/|$)"
    ]
  },
  {
    "id": "master-board",
    "label": "La Régie",
    "shortLabel": "board",
    "pathPatterns": [
      "/master-board(?:[-/]|$)"
    ],
    "repositories": [
      "example/regie"
    ],
    "links": [
      {
        "pattern": "master-board$"
      }
    ],
    "noteOwner": "board",
    "canvasPathPatterns": [
      "/master-board(?:[-/]|$)",
      "master-board-open-any|/Application Support/Master Board(?:/|$)"
    ],
    "repositoryPatterns": [
      "(?:^|/)master-board$"
    ],
    "managerNames": []
  },
  {
    "id": "learning",
    "label": "learning",
    "canvasLabel": "Learning",
    "pathPatterns": [
      "/projects/learning(?:/|$)|/memory(?:/|$)"
    ],
    "repositories": [
      "sample-owner/learning",
      "sample-owner/memory"
    ],
    "noteOwner": "learning",
    "noteSpaces": [
      "learning"
    ],
    "canvasPathPatterns": [
      "(?:^|/)learning(?:/|$)"
    ],
    "repositoryPatterns": [
      "(?:^|/)(?:learning|memory)$"
    ],
    "managerNames": []
  },
  {
    "id": "career",
    "label": "career",
    "private": true,
    "pathPatterns": [
      "/zephyr(?:/|$)"
    ],
    "links": [
      {
        "pattern": "^zephyr$"
      }
    ],
    "canvasPathPatterns": [],
    "managerNames": []
  },
  {
    "id": "acme-os",
    "label": "acme OS",
    "shortLabel": "os",
    "repositories": [
      "acme/acme-os"
    ],
    "links": [
      {
        "pattern": "acme-os$"
      }
    ],
    "managerNames": []
  },
  {
    "id": "models-service",
    "label": "models",
    "shortLabel": "models",
    "repositories": [
      "acme/models-service"
    ],
    "links": [
      {
        "pattern": "models-service$"
      }
    ],
    "managerNames": []
  },
  {
    "id": "learning-system",
    "label": "Learning system",
    "managerNames": []
  }
];
export const useSyntheticProjects = () => setBoardSettings({ owner: 'Test user', timezone: 'Europe/Paris', projects: syntheticProjects });
