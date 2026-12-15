from routers.sortia_router import CORS_HEADERS, dispatch_route


def lambda_handler(event, context):
    return dispatch_route(event, context)
