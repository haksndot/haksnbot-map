import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema
} from '@modelcontextprotocol/sdk/types.js'
import Database from 'better-sqlite3'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DB_PATH = process.env.MAP_DB_PATH || path.join(__dirname, '..', 'locations.db')

// Dimension constants
const DIMENSIONS = ['overworld', 'nether', 'end']

class MapMCP {
  constructor() {
    this.server = new Server(
      { name: 'map-mcp', version: '1.0.0' },
      { capabilities: { tools: {} } }
    )
    this.db = null
    this.initDatabase()
    this.setupHandlers()
  }

  initDatabase() {
    this.db = new Database(DB_PATH)

    // Main locations table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS locations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        x REAL NOT NULL,
        y REAL NOT NULL,
        z REAL NOT NULL,
        dimension TEXT DEFAULT 'overworld',
        description TEXT,
        tags TEXT DEFAULT '[]',
        owner TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `)

    // Create index for dimension queries
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_locations_dimension ON locations(dimension)
    `)

    // Create index for coordinate-based queries
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_locations_coords ON locations(x, y, z)
    `)

    // FTS5 virtual table for full-text search
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS locations_fts USING fts5(
        name,
        description,
        tags,
        content='locations',
        content_rowid='id'
      )
    `)

    // Triggers to keep FTS in sync
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS locations_ai AFTER INSERT ON locations BEGIN
        INSERT INTO locations_fts(rowid, name, description, tags)
        VALUES (new.id, new.name, new.description, new.tags);
      END
    `)

    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS locations_ad AFTER DELETE ON locations BEGIN
        INSERT INTO locations_fts(locations_fts, rowid, name, description, tags)
        VALUES ('delete', old.id, old.name, old.description, old.tags);
      END
    `)

    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS locations_au AFTER UPDATE ON locations BEGIN
        INSERT INTO locations_fts(locations_fts, rowid, name, description, tags)
        VALUES ('delete', old.id, old.name, old.description, old.tags);
        INSERT INTO locations_fts(rowid, name, description, tags)
        VALUES (new.id, new.name, new.description, new.tags);
      END
    `)

    console.error(`Map database initialized at ${DB_PATH}`)
  }

  setupHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, () => this.listTools())
    this.server.setRequestHandler(CallToolRequestSchema, (req) => this.callTool(req))
  }

  listTools() {
    return {
      tools: [
        {
          name: 'save_location',
          description: 'Save a named location with coordinates. Updates if name already exists.',
          inputSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Unique name for this location (e.g., "spawn", "my_base", "diamond_mine")'
              },
              x: { type: 'number', description: 'X coordinate' },
              y: { type: 'number', description: 'Y coordinate' },
              z: { type: 'number', description: 'Z coordinate' },
              dimension: {
                type: 'string',
                enum: DIMENSIONS,
                description: 'Dimension (overworld, nether, end). Defaults to overworld.'
              },
              description: {
                type: 'string',
                description: 'Optional description of what this location is'
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional tags for categorization (e.g., ["farm", "public", "mine"])'
              },
              owner: {
                type: 'string',
                description: 'Optional owner/creator of this location (player name)'
              }
            },
            required: ['name', 'x', 'y', 'z']
          }
        },
        {
          name: 'get_location',
          description: 'Get a specific location by name',
          inputSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Name of the location to retrieve'
              }
            },
            required: ['name']
          }
        },
        {
          name: 'list_locations',
          description: 'List all saved locations with optional filtering',
          inputSchema: {
            type: 'object',
            properties: {
              dimension: {
                type: 'string',
                enum: DIMENSIONS,
                description: 'Filter by dimension'
              },
              owner: {
                type: 'string',
                description: 'Filter by owner'
              },
              limit: {
                type: 'number',
                description: 'Maximum number of results (default: 50)'
              }
            }
          }
        },
        {
          name: 'delete_location',
          description: 'Delete a saved location by name',
          inputSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Name of the location to delete'
              }
            },
            required: ['name']
          }
        },
        {
          name: 'search_locations',
          description: 'Full-text search across location names, descriptions, and tags',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Search query (supports FTS5 syntax like "farm OR mine")'
              },
              limit: {
                type: 'number',
                description: 'Maximum number of results (default: 20)'
              }
            },
            required: ['query']
          }
        },
        {
          name: 'find_by_tags',
          description: 'Find locations that have all specified tags',
          inputSchema: {
            type: 'object',
            properties: {
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Tags to search for (locations must have ALL specified tags)'
              },
              match_any: {
                type: 'boolean',
                description: 'If true, match locations with ANY of the tags instead of ALL (default: false)'
              },
              dimension: {
                type: 'string',
                enum: DIMENSIONS,
                description: 'Optional dimension filter'
              },
              limit: {
                type: 'number',
                description: 'Maximum number of results (default: 50)'
              }
            },
            required: ['tags']
          }
        },
        {
          name: 'list_tags',
          description: 'Get all unique tags used across all locations',
          inputSchema: {
            type: 'object',
            properties: {}
          }
        },
        {
          name: 'get_distance',
          description: 'Calculate distance between two points. Can use location names or raw coordinates.',
          inputSchema: {
            type: 'object',
            properties: {
              from_name: {
                type: 'string',
                description: 'Name of starting location (use this OR from_x/y/z)'
              },
              from_x: { type: 'number', description: 'Starting X coordinate' },
              from_y: { type: 'number', description: 'Starting Y coordinate' },
              from_z: { type: 'number', description: 'Starting Z coordinate' },
              to_name: {
                type: 'string',
                description: 'Name of destination location (use this OR to_x/y/z)'
              },
              to_x: { type: 'number', description: 'Destination X coordinate' },
              to_y: { type: 'number', description: 'Destination Y coordinate' },
              to_z: { type: 'number', description: 'Destination Z coordinate' }
            }
          }
        },
        {
          name: 'find_nearest',
          description: 'Find the nearest saved locations to given coordinates',
          inputSchema: {
            type: 'object',
            properties: {
              x: { type: 'number', description: 'Reference X coordinate' },
              y: { type: 'number', description: 'Reference Y coordinate' },
              z: { type: 'number', description: 'Reference Z coordinate' },
              from_name: {
                type: 'string',
                description: 'Or use a saved location name as reference point'
              },
              dimension: {
                type: 'string',
                enum: DIMENSIONS,
                description: 'Filter by dimension (default: overworld)'
              },
              limit: {
                type: 'number',
                description: 'Number of nearest locations to return (default: 5)'
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional: only consider locations with these tags'
              },
              exclude_names: {
                type: 'array',
                items: { type: 'string' },
                description: 'Location names to exclude from results'
              }
            }
          }
        },
        {
          name: 'find_in_radius',
          description: 'Find all locations within a specified radius of a point',
          inputSchema: {
            type: 'object',
            properties: {
              x: { type: 'number', description: 'Center X coordinate' },
              y: { type: 'number', description: 'Center Y coordinate' },
              z: { type: 'number', description: 'Center Z coordinate' },
              from_name: {
                type: 'string',
                description: 'Or use a saved location name as center point'
              },
              radius: {
                type: 'number',
                description: 'Search radius in blocks'
              },
              dimension: {
                type: 'string',
                enum: DIMENSIONS,
                description: 'Filter by dimension (default: overworld)'
              },
              include_y: {
                type: 'boolean',
                description: 'Include Y coordinate in distance calculation (default: true for 3D distance)'
              }
            },
            required: ['radius']
          }
        },
        {
          name: 'get_nether_coords',
          description: 'Convert overworld coordinates to nether coordinates (divide by 8) or vice versa',
          inputSchema: {
            type: 'object',
            properties: {
              x: { type: 'number', description: 'X coordinate' },
              z: { type: 'number', description: 'Z coordinate' },
              from_dimension: {
                type: 'string',
                enum: ['overworld', 'nether'],
                description: 'Source dimension (converts TO the other dimension)'
              },
              location_name: {
                type: 'string',
                description: 'Or use a saved location name'
              }
            }
          }
        },
        {
          name: 'add_tags',
          description: 'Add tags to an existing location',
          inputSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Name of the location'
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Tags to add'
              }
            },
            required: ['name', 'tags']
          }
        },
        {
          name: 'remove_tags',
          description: 'Remove tags from an existing location',
          inputSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Name of the location'
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Tags to remove'
              }
            },
            required: ['name', 'tags']
          }
        },
        {
          name: 'get_location_stats',
          description: 'Get statistics about saved locations',
          inputSchema: {
            type: 'object',
            properties: {}
          }
        }
      ]
    }
  }

  async callTool(request) {
    const { name, arguments: args = {} } = request.params

    try {
      switch (name) {
        case 'save_location':
          return this.saveLocation(args)
        case 'get_location':
          return this.getLocation(args)
        case 'list_locations':
          return this.listLocations(args)
        case 'delete_location':
          return this.deleteLocation(args)
        case 'search_locations':
          return this.searchLocations(args)
        case 'find_by_tags':
          return this.findByTags(args)
        case 'list_tags':
          return this.listTags()
        case 'get_distance':
          return this.getDistance(args)
        case 'find_nearest':
          return this.findNearest(args)
        case 'find_in_radius':
          return this.findInRadius(args)
        case 'get_nether_coords':
          return this.getNetherCoords(args)
        case 'add_tags':
          return this.addTags(args)
        case 'remove_tags':
          return this.removeTags(args)
        case 'get_location_stats':
          return this.getLocationStats()
        default:
          return this.error(`Unknown tool: ${name}`)
      }
    } catch (err) {
      return this.error(err.message)
    }
  }

  // Helper methods
  text(msg) {
    return { content: [{ type: 'text', text: msg }] }
  }

  json(obj) {
    return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] }
  }

  error(msg) {
    return { content: [{ type: 'text', text: `Error: ${msg}` }], isError: true }
  }

  formatLocation(loc) {
    return {
      name: loc.name,
      coordinates: { x: loc.x, y: loc.y, z: loc.z },
      dimension: loc.dimension,
      description: loc.description,
      tags: JSON.parse(loc.tags || '[]'),
      owner: loc.owner,
      created_at: loc.created_at,
      updated_at: loc.updated_at
    }
  }

  calculateDistance(x1, y1, z1, x2, y2, z2, include_y = true) {
    const dx = x2 - x1
    const dz = z2 - z1
    if (include_y) {
      const dy = y2 - y1
      return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
    return Math.sqrt(dx * dx + dz * dz)
  }

  getLocationByName(name) {
    const stmt = this.db.prepare('SELECT * FROM locations WHERE name = ? COLLATE NOCASE')
    return stmt.get(name)
  }

  // Tool implementations
  saveLocation(args) {
    const { name, x, y, z, dimension = 'overworld', description = null, tags = [], owner = null } = args

    if (!DIMENSIONS.includes(dimension)) {
      return this.error(`Invalid dimension. Must be one of: ${DIMENSIONS.join(', ')}`)
    }

    // Check if location exists
    const existing = this.getLocationByName(name)

    if (existing) {
      // Update existing location
      const stmt = this.db.prepare(`
        UPDATE locations
        SET x = ?, y = ?, z = ?, dimension = ?, description = ?, tags = ?, owner = COALESCE(?, owner), updated_at = CURRENT_TIMESTAMP
        WHERE name = ? COLLATE NOCASE
      `)
      stmt.run(x, y, z, dimension, description, JSON.stringify(tags), owner, name)
      return this.json({
        success: true,
        action: 'updated',
        location: this.formatLocation(this.getLocationByName(name))
      })
    } else {
      // Insert new location
      const stmt = this.db.prepare(`
        INSERT INTO locations (name, x, y, z, dimension, description, tags, owner)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const result = stmt.run(name, x, y, z, dimension, description, JSON.stringify(tags), owner)
      return this.json({
        success: true,
        action: 'created',
        id: result.lastInsertRowid,
        location: this.formatLocation(this.getLocationByName(name))
      })
    }
  }

  getLocation(args) {
    const { name } = args
    const location = this.getLocationByName(name)

    if (!location) {
      return this.error(`Location not found: ${name}`)
    }

    return this.json(this.formatLocation(location))
  }

  listLocations(args) {
    const { dimension, owner, limit = 50 } = args

    let sql = 'SELECT * FROM locations WHERE 1=1'
    const params = []

    if (dimension) {
      sql += ' AND dimension = ?'
      params.push(dimension)
    }
    if (owner) {
      sql += ' AND owner = ? COLLATE NOCASE'
      params.push(owner)
    }

    sql += ' ORDER BY name COLLATE NOCASE LIMIT ?'
    params.push(limit)

    const stmt = this.db.prepare(sql)
    const locations = stmt.all(...params)

    return this.json({
      count: locations.length,
      locations: locations.map(loc => this.formatLocation(loc))
    })
  }

  deleteLocation(args) {
    const { name } = args

    const existing = this.getLocationByName(name)
    if (!existing) {
      return this.error(`Location not found: ${name}`)
    }

    const stmt = this.db.prepare('DELETE FROM locations WHERE name = ? COLLATE NOCASE')
    stmt.run(name)

    return this.json({
      success: true,
      deleted: name
    })
  }

  searchLocations(args) {
    const { query, limit = 20 } = args

    const stmt = this.db.prepare(`
      SELECT l.*, bm25(locations_fts) as rank
      FROM locations l
      JOIN locations_fts fts ON l.id = fts.rowid
      WHERE locations_fts MATCH ?
      ORDER BY rank
      LIMIT ?
    `)

    const locations = stmt.all(query, limit)

    return this.json({
      query,
      count: locations.length,
      locations: locations.map(loc => this.formatLocation(loc))
    })
  }

  findByTags(args) {
    const { tags, match_any = false, dimension, limit = 50 } = args

    // Get all locations and filter by tags in JS (more flexible)
    let sql = 'SELECT * FROM locations WHERE 1=1'
    const params = []

    if (dimension) {
      sql += ' AND dimension = ?'
      params.push(dimension)
    }

    sql += ' ORDER BY name COLLATE NOCASE'
    const stmt = this.db.prepare(sql)
    const allLocations = stmt.all(...params)

    // Filter by tags
    const filtered = allLocations.filter(loc => {
      const locTags = JSON.parse(loc.tags || '[]').map(t => t.toLowerCase())
      const searchTags = tags.map(t => t.toLowerCase())

      if (match_any) {
        return searchTags.some(t => locTags.includes(t))
      } else {
        return searchTags.every(t => locTags.includes(t))
      }
    }).slice(0, limit)

    return this.json({
      tags,
      match_mode: match_any ? 'any' : 'all',
      count: filtered.length,
      locations: filtered.map(loc => this.formatLocation(loc))
    })
  }

  listTags() {
    const stmt = this.db.prepare('SELECT tags FROM locations')
    const rows = stmt.all()

    const tagCounts = {}
    for (const row of rows) {
      const tags = JSON.parse(row.tags || '[]')
      for (const tag of tags) {
        const normalized = tag.toLowerCase()
        tagCounts[normalized] = (tagCounts[normalized] || 0) + 1
      }
    }

    // Sort by count descending
    const sortedTags = Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }))

    return this.json({
      total_tags: sortedTags.length,
      tags: sortedTags
    })
  }

  getDistance(args) {
    const { from_name, from_x, from_y, from_z, to_name, to_x, to_y, to_z } = args

    let x1, y1, z1, x2, y2, z2
    let fromLabel, toLabel

    // Resolve "from" coordinates
    if (from_name) {
      const loc = this.getLocationByName(from_name)
      if (!loc) return this.error(`Location not found: ${from_name}`)
      x1 = loc.x
      y1 = loc.y
      z1 = loc.z
      fromLabel = from_name
    } else if (from_x !== undefined && from_y !== undefined && from_z !== undefined) {
      x1 = from_x
      y1 = from_y
      z1 = from_z
      fromLabel = `(${x1}, ${y1}, ${z1})`
    } else {
      return this.error('Must provide either from_name or from_x/from_y/from_z')
    }

    // Resolve "to" coordinates
    if (to_name) {
      const loc = this.getLocationByName(to_name)
      if (!loc) return this.error(`Location not found: ${to_name}`)
      x2 = loc.x
      y2 = loc.y
      z2 = loc.z
      toLabel = to_name
    } else if (to_x !== undefined && to_y !== undefined && to_z !== undefined) {
      x2 = to_x
      y2 = to_y
      z2 = to_z
      toLabel = `(${x2}, ${y2}, ${z2})`
    } else {
      return this.error('Must provide either to_name or to_x/to_y/to_z')
    }

    const distance3d = this.calculateDistance(x1, y1, z1, x2, y2, z2, true)
    const distance2d = this.calculateDistance(x1, y1, z1, x2, y2, z2, false)

    return this.json({
      from: fromLabel,
      to: toLabel,
      distance_3d: Math.round(distance3d * 10) / 10,
      distance_2d: Math.round(distance2d * 10) / 10,
      delta: {
        x: x2 - x1,
        y: y2 - y1,
        z: z2 - z1
      }
    })
  }

  findNearest(args) {
    const { x, y, z, from_name, dimension = 'overworld', limit = 5, tags, exclude_names = [] } = args

    let refX, refY, refZ

    if (from_name) {
      const loc = this.getLocationByName(from_name)
      if (!loc) return this.error(`Location not found: ${from_name}`)
      refX = loc.x
      refY = loc.y
      refZ = loc.z
    } else if (x !== undefined && y !== undefined && z !== undefined) {
      refX = x
      refY = y
      refZ = z
    } else {
      return this.error('Must provide either from_name or x/y/z coordinates')
    }

    // Get all locations in dimension
    const stmt = this.db.prepare('SELECT * FROM locations WHERE dimension = ?')
    let locations = stmt.all(dimension)

    // Exclude specified names
    const excludeSet = new Set(exclude_names.map(n => n.toLowerCase()))
    if (from_name) {
      excludeSet.add(from_name.toLowerCase())
    }
    locations = locations.filter(loc => !excludeSet.has(loc.name.toLowerCase()))

    // Filter by tags if specified
    if (tags && tags.length > 0) {
      const searchTags = tags.map(t => t.toLowerCase())
      locations = locations.filter(loc => {
        const locTags = JSON.parse(loc.tags || '[]').map(t => t.toLowerCase())
        return searchTags.some(t => locTags.includes(t))
      })
    }

    // Calculate distances and sort
    const withDistances = locations.map(loc => ({
      ...loc,
      distance: this.calculateDistance(refX, refY, refZ, loc.x, loc.y, loc.z)
    }))

    withDistances.sort((a, b) => a.distance - b.distance)

    const nearest = withDistances.slice(0, limit)

    return this.json({
      reference: from_name || { x: refX, y: refY, z: refZ },
      dimension,
      count: nearest.length,
      locations: nearest.map(loc => ({
        ...this.formatLocation(loc),
        distance: Math.round(loc.distance * 10) / 10
      }))
    })
  }

  findInRadius(args) {
    const { x, y, z, from_name, radius, dimension = 'overworld', include_y = true } = args

    let refX, refY, refZ

    if (from_name) {
      const loc = this.getLocationByName(from_name)
      if (!loc) return this.error(`Location not found: ${from_name}`)
      refX = loc.x
      refY = loc.y
      refZ = loc.z
    } else if (x !== undefined && y !== undefined && z !== undefined) {
      refX = x
      refY = y
      refZ = z
    } else {
      return this.error('Must provide either from_name or x/y/z coordinates')
    }

    // Get all locations in dimension
    const stmt = this.db.prepare('SELECT * FROM locations WHERE dimension = ?')
    const locations = stmt.all(dimension)

    // Filter by radius
    const inRadius = locations
      .map(loc => ({
        ...loc,
        distance: this.calculateDistance(refX, refY, refZ, loc.x, loc.y, loc.z, include_y)
      }))
      .filter(loc => loc.distance <= radius)
      .sort((a, b) => a.distance - b.distance)

    return this.json({
      center: from_name || { x: refX, y: refY, z: refZ },
      radius,
      dimension,
      distance_mode: include_y ? '3D' : '2D (horizontal only)',
      count: inRadius.length,
      locations: inRadius.map(loc => ({
        ...this.formatLocation(loc),
        distance: Math.round(loc.distance * 10) / 10
      }))
    })
  }

  getNetherCoords(args) {
    const { x, z, from_dimension = 'overworld', location_name } = args

    let sourceX, sourceZ, sourceDim

    if (location_name) {
      const loc = this.getLocationByName(location_name)
      if (!loc) return this.error(`Location not found: ${location_name}`)
      sourceX = loc.x
      sourceZ = loc.z
      sourceDim = loc.dimension
    } else if (x !== undefined && z !== undefined) {
      sourceX = x
      sourceZ = z
      sourceDim = from_dimension
    } else {
      return this.error('Must provide either location_name or x/z coordinates')
    }

    if (sourceDim !== 'overworld' && sourceDim !== 'nether') {
      return this.error('Nether coordinate conversion only works between overworld and nether')
    }

    let result
    if (sourceDim === 'overworld') {
      result = {
        source: { dimension: 'overworld', x: sourceX, z: sourceZ },
        converted: { dimension: 'nether', x: Math.floor(sourceX / 8), z: Math.floor(sourceZ / 8) },
        note: 'Overworld coordinates divided by 8 for nether equivalent'
      }
    } else {
      result = {
        source: { dimension: 'nether', x: sourceX, z: sourceZ },
        converted: { dimension: 'overworld', x: sourceX * 8, z: sourceZ * 8 },
        note: 'Nether coordinates multiplied by 8 for overworld equivalent'
      }
    }

    return this.json(result)
  }

  addTags(args) {
    const { name, tags } = args

    const existing = this.getLocationByName(name)
    if (!existing) {
      return this.error(`Location not found: ${name}`)
    }

    const currentTags = JSON.parse(existing.tags || '[]')
    const newTags = [...new Set([...currentTags, ...tags])]

    const stmt = this.db.prepare(`
      UPDATE locations SET tags = ?, updated_at = CURRENT_TIMESTAMP
      WHERE name = ? COLLATE NOCASE
    `)
    stmt.run(JSON.stringify(newTags), name)

    return this.json({
      success: true,
      name,
      added_tags: tags.filter(t => !currentTags.includes(t)),
      all_tags: newTags
    })
  }

  removeTags(args) {
    const { name, tags } = args

    const existing = this.getLocationByName(name)
    if (!existing) {
      return this.error(`Location not found: ${name}`)
    }

    const currentTags = JSON.parse(existing.tags || '[]')
    const tagsToRemove = tags.map(t => t.toLowerCase())
    const newTags = currentTags.filter(t => !tagsToRemove.includes(t.toLowerCase()))

    const stmt = this.db.prepare(`
      UPDATE locations SET tags = ?, updated_at = CURRENT_TIMESTAMP
      WHERE name = ? COLLATE NOCASE
    `)
    stmt.run(JSON.stringify(newTags), name)

    return this.json({
      success: true,
      name,
      removed_tags: tags.filter(t => currentTags.map(ct => ct.toLowerCase()).includes(t.toLowerCase())),
      remaining_tags: newTags
    })
  }

  getLocationStats() {
    const totalStmt = this.db.prepare('SELECT COUNT(*) as count FROM locations')
    const total = totalStmt.get().count

    const byDimensionStmt = this.db.prepare(`
      SELECT dimension, COUNT(*) as count
      FROM locations
      GROUP BY dimension
      ORDER BY count DESC
    `)
    const byDimension = byDimensionStmt.all()

    const byOwnerStmt = this.db.prepare(`
      SELECT COALESCE(owner, '(no owner)') as owner, COUNT(*) as count
      FROM locations
      GROUP BY owner
      ORDER BY count DESC
      LIMIT 10
    `)
    const byOwner = byOwnerStmt.all()

    const recentStmt = this.db.prepare(`
      SELECT name, created_at
      FROM locations
      ORDER BY created_at DESC
      LIMIT 5
    `)
    const recent = recentStmt.all()

    // Tag stats
    const tagInfo = JSON.parse(this.listTags().content[0].text)

    return this.json({
      total_locations: total,
      by_dimension: byDimension,
      top_owners: byOwner,
      total_unique_tags: tagInfo.total_tags,
      top_tags: tagInfo.tags.slice(0, 10),
      recent_locations: recent
    })
  }

  async run() {
    const transport = new StdioServerTransport()
    await this.server.connect(transport)
    console.error('Map MCP server running')
  }
}

const server = new MapMCP()
server.run().catch(console.error)
