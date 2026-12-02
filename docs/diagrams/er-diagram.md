# ClientSphere Database ER Diagram

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ TEAMS : has
  ORGANIZATIONS ||--o{ USERS : has
  TEAMS ||--o{ TEAM_MEMBERS : groups
  USERS ||--o{ TEAM_MEMBERS : belongs
  ORGANIZATIONS ||--o{ COMPANIES : owns
  ORGANIZATIONS ||--o{ CONTACTS : owns
  ORGANIZATIONS ||--o{ LEADS : owns
  ORGANIZATIONS ||--o{ OPPORTUNITIES : owns
  CONTACTS ||--o{ CONTACT_COMPANIES : links
  COMPANIES ||--o{ CONTACT_COMPANIES : links
  PIPELINES ||--o{ STAGES : contains
  STAGES ||--o{ STAGE_TRANSITIONS : allows
  PIPELINES ||--o{ OPPORTUNITIES : tracks
  STAGES ||--o{ OPPORTUNITIES : places
  OPPORTUNITIES ||--o{ OPPORTUNITY_CONTACTS : involves
  CONTACTS ||--o{ OPPORTUNITY_CONTACTS : participates
  OPPORTUNITIES ||--o{ OPPORTUNITY_TEAM : collaborates
  USERS ||--o{ OPPORTUNITY_TEAM : joins
  OPPORTUNITIES ||--o{ STAGE_HISTORY : logs
  ACTIVITIES }o--o| LEADS : references
  ACTIVITIES }o--o| CONTACTS : references
  ACTIVITIES }o--o| COMPANIES : references
  ACTIVITIES }o--o| OPPORTUNITIES : references
  AUTOMATION_RULES ||--o{ AUTOMATION_RUNS : triggers
  AUTOMATION_RUNS ||--o{ AUTOMATION_STEPS : executes
  IMPORTS ||--o{ IMPORT_ROWS : contains
```
